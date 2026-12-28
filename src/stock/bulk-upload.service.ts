import { Injectable } from '@nestjs/common';
import { Department, type Prisma, StockKind } from '../../generated/cnc-client';
import { AuditService, staffActor } from '../audit/audit.service';
import type { StaffPrincipal } from '../auth/staff-principal';
import { type CsvFile, csvDocument } from '../common/csv';
import { decimalQty, formatQty, toQty } from '../common/stock-qty';
import { CncPrismaService } from '../prisma/cnc-prisma.service';
import {
  type ExistingStockItem,
  planRecipes,
  planStockItems,
  RECIPE_HEADERS,
  STOCK_ITEM_HEADERS,
  type UploadDish,
} from './bulk-upload-rules';
import type { BulkUploadResponse } from './dto/bulk-upload.dto';
import {
  KitchenMappingService,
  readKitchenMappings,
} from './kitchen-mapping.service';
import { rethrowStockNameClash } from './stock-item-name';

type Tx = Prisma.TransactionClient;

/** The reason an uploaded change carries in the history. */
const UPLOAD_REASON = 'Bulk upload';

/** A few hundred dishes, each locked, replaced and audited, in one go. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** Excel reads a CSV as UTF-8 only when it opens with this mark. */
const BYTE_ORDER_MARK = '\uFEFF';

/** The dishes a recipe may be written for: food, and made drinks. */
const RECIPE_DISHES: Prisma.MenuItemWhereInput = {
  OR: [{ department: Department.RESTAURANT }, { made: true }],
};

/**
 * Bulk upload of kitchen stock items and recipes (the founder's new fixes of
 * 2026-12-28), so they can be entered before the opening count without
 * typing each one into a form.
 *
 * Each has a template filled with what CNC holds now, so a manager can add
 * rows to it, or correct the ones there. An upload is checked first and
 * saves nothing; the same file is then sent again to save. A save is one
 * transaction: a file with any problem changes nothing. Sending the same
 * file twice changes nothing the second time.
 *
 * Neither moves stock. A new item starts at zero until it is received,
 * issued or counted.
 */
@Injectable()
export class BulkUploadService {
  constructor(
    private readonly prisma: CncPrismaService,
    private readonly mappings: KitchenMappingService,
    private readonly audit: AuditService,
  ) {}

  /** The kitchen's stock items as they are now, under the headings. */
  async stockItemsTemplate(): Promise<CsvFile> {
    const items = await this.stockItems(this.prisma);

    return {
      filename: 'cnc-stock-items.csv',
      body:
        BYTE_ORDER_MARK +
        csvDocument(
          [...STOCK_ITEM_HEADERS],
          items
            .filter((item) => item.isKitchen)
            .map((item) => [
              item.name,
              item.unit,
              item.pack,
              String(item.factor),
              formatQty(item.minimum),
            ]),
        ),
    };
  }

  /**
   * Every dish and made drink on the menu with its recipe as it is now, and
   * a blank row for each option (and for every option) that has none.
   */
  async recipesTemplate(): Promise<CsvFile> {
    const dishes = await this.dishes(this.prisma);
    const names = new Map(
      (await this.stockItems(this.prisma)).map((item) => [item.id, item.name]),
    );

    return {
      filename: 'cnc-recipes.csv',
      body:
        BYTE_ORDER_MARK +
        csvDocument(
          [...RECIPE_HEADERS],
          dishes.flatMap((dish) =>
            ['', ...dish.choiceOptions].flatMap((option) => {
              const lines = dish.lines.filter((line) => line.option === option);

              return lines.length === 0
                ? [[dish.name, option, '', '']]
                : lines.map((line) => [
                    dish.name,
                    option,
                    names.get(line.stockItemId) ?? '',
                    formatQty(line.qty),
                  ]);
            }),
          ),
        ),
    };
  }

  /** `stockitem.create` and `stockitem.save` for every row that differs. */
  async uploadStockItems(
    actor: StaffPrincipal,
    bytes: Buffer,
    save: boolean,
    ipAddress: string,
  ): Promise<BulkUploadResponse> {
    return this.run(async (tx) => {
      if (save) {
        // Two uploads, or an upload and Units, one after the other.
        await tx.$queryRaw`SELECT "id" FROM "StockItem" ORDER BY "id" FOR UPDATE`;
      }

      const existing = await this.stockItems(tx);
      const { plan, problems } = planStockItems(bytes, existing);
      const saving = save && problems.length === 0;

      if (saving) {
        const held = new Map(existing.map((item) => [item.id, item]));

        for (const item of plan.create) {
          const row = await tx.stockItem.create({
            data: {
              name: item.name,
              kind: StockKind.KITCHEN,
              unit: item.unit,
              pack: item.pack,
              factor: item.factor,
              minimum: decimalQty(item.minimum),
            },
            select: { id: true },
          });

          await this.audit.record(
            {
              actor: staffActor(actor),
              action: 'stockitem.create',
              ref: row.id,
              after: item,
              reason: UPLOAD_REASON,
              ipAddress,
            },
            tx,
          );
        }

        for (const { id, ...item } of plan.change) {
          const before = held.get(id)!;

          await tx.stockItem.update({
            where: { id },
            data: {
              unit: item.unit,
              pack: item.pack,
              factor: item.factor,
              minimum: decimalQty(item.minimum),
              version: { increment: 1 },
            },
            select: { id: true },
          });

          await this.audit.record(
            {
              actor: staffActor(actor),
              action: 'stockitem.save',
              ref: id,
              before: {
                name: before.name,
                unit: before.unit,
                pack: before.pack,
                factor: before.factor,
                minimum: before.minimum,
              },
              after: item,
              reason: UPLOAD_REASON,
              ipAddress,
            },
            tx,
          );
        }
      }

      return {
        saved: saving,
        problems,
        added: plan.create.map((item) => item.name),
        changed: plan.change.map((item) => item.name),
        unchanged: plan.unchanged,
      };
    }).catch(rethrowStockNameClash);
  }

  /** `mapping.save` for every dish in the file whose recipe differs. */
  async uploadRecipes(
    actor: StaffPrincipal,
    bytes: Buffer,
    save: boolean,
    ipAddress: string,
  ): Promise<BulkUploadResponse> {
    return this.run(async (tx) => {
      if (save) {
        // In id order, as every upload takes them, so two cannot deadlock.
        await tx.$queryRaw`SELECT "id" FROM "MenuItem" ORDER BY "id" FOR UPDATE`;
      }

      const dishes = await this.dishes(tx);
      const items = (await this.stockItems(tx)).filter((i) => i.isKitchen);
      const { plan, problems } = planRecipes(bytes, dishes, items);
      const saving = save && problems.length === 0;

      if (saving) {
        const bySlug = new Map(dishes.map((dish) => [dish.id, dish]));

        for (const recipe of plan.recipes) {
          const dish = bySlug.get(recipe.menuItemId)!;

          await this.mappings.replace(
            tx,
            actor,
            { ...dish, choiceOptions: [...dish.choiceOptions] },
            recipe.lines,
            ipAddress,
            UPLOAD_REASON,
          );
        }
      }

      return {
        saved: saving,
        problems,
        added: plan.recipes.filter((r) => r.isNew).map((r) => r.name),
        changed: plan.recipes.filter((r) => !r.isNew).map((r) => r.name),
        unchanged: plan.unchanged,
      };
    });
  }

  private run<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work, { timeout: UPLOAD_TIMEOUT_MS });
  }

  private async stockItems(
    client: Pick<Tx, 'stockItem'>,
  ): Promise<ExistingStockItem[]> {
    const rows = await client.stockItem.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        kind: true,
        unit: true,
        pack: true,
        factor: true,
        minimum: true,
      },
    });

    return rows.map(({ kind, minimum, ...item }) => ({
      ...item,
      minimum: toQty(minimum),
      isKitchen: kind === StockKind.KITCHEN,
    }));
  }

  private async dishes(
    client: Pick<Tx, 'menuItem' | 'kitchenMapping' | 'stockItem'>,
  ): Promise<(UploadDish & { slug: string })[]> {
    const rows = await client.menuItem.findMany({
      where: RECIPE_DISHES,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, slug: true, name: true, choiceOptions: true },
    });
    const recipes = await readKitchenMappings(client);

    return rows.map((row) => ({ ...row, lines: recipes.get(row.id) ?? [] }));
  }
}
