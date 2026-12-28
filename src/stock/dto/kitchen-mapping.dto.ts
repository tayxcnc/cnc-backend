import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { POSITIVE_STOCK_LINES, ValidLines } from '../../common/command-lines';
import { MAPPING_PORTION_MESSAGE } from '../stock-messages';

/**
 * A recipe line's option as it is stored: trimmed, and `''` for a line every
 * serving uses. Anything but text comes back as it was sent, which the
 * service refuses because no dish offers it.
 */
export function mappingOption(value: unknown): unknown {
  if (value === undefined || value === null) return '';

  return typeof value === 'string' ? value.trim() : value;
}

/** One expected portion in a comparison rule. */
export class KitchenMappingLineRequest {
  @ApiProperty({ description: 'StockItem.id of a Kitchen item.' })
  stockItemId!: string;

  @ApiProperty({ minimum: 1, example: 1 })
  qty!: number;

  @ApiPropertyOptional({
    example: 'Mash',
    description:
      'One of the dish’s options, when only that choice uses this item. ' +
      'Missing or blank: every serving uses it.',
  })
  option?: string;
}

/**
 * Body of `PUT /staff/kitchen-mappings/:menuItemId`: `mapping.save`, which
 * replaces the dish's whole rule ("Add or Replace a Portion Mapping").
 */
export class SaveKitchenMappingRequest {
  @ApiProperty({
    type: KitchenMappingLineRequest,
    isArray: true,
    description:
      'At least one Kitchen item, each once per option, above zero with up ' +
      'to 3 decimal places.',
  })
  @ValidLines({
    ...POSITIVE_STOCK_LINES,
    idMessage: MAPPING_PORTION_MESSAGE,
    lineKey: (line) =>
      JSON.stringify([line.stockItemId, mappingOption(line.option)]),
  })
  lines!: KitchenMappingLineRequest[];
}

export class KitchenMappingLineResponse {
  @ApiProperty() stockItemId!: string;
  @ApiProperty() stockItemName!: string;
  @ApiProperty({ description: 'Blank when every serving uses the item.' })
  option!: string;
  @ApiProperty() qty!: number;
}

/** A Restaurant dish's comparison rule. */
export class KitchenMappingResponse {
  @ApiProperty() menuItemId!: string;
  @ApiProperty() menuItemSlug!: string;
  @ApiProperty() menuItemName!: string;
  @ApiProperty({ type: KitchenMappingLineResponse, isArray: true })
  lines!: KitchenMappingLineResponse[];
}

export class KitchenMappingPageResponse {
  @ApiProperty({ type: KitchenMappingResponse, isArray: true })
  data!: KitchenMappingResponse[];
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty() total!: number;
}
