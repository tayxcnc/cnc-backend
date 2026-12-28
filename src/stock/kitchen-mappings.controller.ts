import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentStaff } from '../auth/decorators/current-staff.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CncStaffGuard } from '../auth/guards/cnc-staff.guard';
import type { StaffPrincipal } from '../auth/staff-principal';
import { clientAddressOf } from '../common/client-address';
import { ApiErrorResponse } from '../common/dto/api-error.response';
import { PaginationQuery } from '../common/dto/pagination.query';
import {
  KitchenMappingPageResponse,
  KitchenMappingResponse,
  SaveKitchenMappingRequest,
} from './dto/kitchen-mapping.dto';
import { KitchenMappingService } from './kitchen-mapping.service';

const UNAUTHORISED = {
  status: 401,
  description: 'No bearer token, or one that fails verification.',
  type: ApiErrorResponse,
} as const;

const NOT_A_MANAGER = {
  status: 403,
  description:
    'Not a manager ("Your current staff role cannot perform this action.").',
  type: ApiErrorResponse,
} as const;

/**
 * Settings → Recipes (plan §5.4; card C4-2; "Kitchen Comparison Rules"
 * until the founder's fixes of 2026-12-18). Managers only. The kitchen
 * reads a docket's recipe lines at `GET /staff/kitchen/recipes/:docketRef`.
 */
@ApiTags('Settings')
@ApiBearerAuth()
@UseGuards(CncStaffGuard)
@Roles()
@Controller('staff/kitchen-mappings')
export class KitchenMappingsController {
  constructor(private readonly mappings: KitchenMappingService) {}

  @Get()
  @ApiOperation({
    operationId: 'staffKitchenMappings',
    summary: 'Recipes',
    description:
      'The Restaurant dishes and made drinks that have a rule, by name, ' +
      'each with its expected Kitchen portions.',
  })
  @ApiResponse({ status: 200, type: KitchenMappingPageResponse })
  @ApiResponse({
    status: 400,
    description: 'A bad page.',
    type: ApiErrorResponse,
  })
  @ApiResponse(UNAUTHORISED)
  @ApiResponse(NOT_A_MANAGER)
  list(@Query() query: PaginationQuery): Promise<KitchenMappingPageResponse> {
    return this.mappings.list(query);
  }

  @Put(':menuItemId')
  @ApiParam({
    name: 'menuItemId',
    description: 'MenuItem.id of a Restaurant dish or a made drink.',
  })
  @ApiOperation({
    operationId: 'staffKitchenMappingSave',
    summary: 'Add or replace a dish’s recipe (mapping.save)',
    description:
      'Replaces the dish’s whole recipe. A line with an `option` counts only ' +
      'when that option was chosen; a line without one counts for every ' +
      'option. Saving moves no stock: the kitchen entry starts from these ' +
      'amounts, the kitchen changes what was different, and a difference ' +
      'is flagged.',
  })
  @ApiResponse({ status: 200, type: KitchenMappingResponse })
  @ApiResponse({
    status: 400,
    description:
      '"Choose a food menu item or a made drink.", "Add at least one ' +
      'item.", "Combine duplicate items into one quantity.", "Quantities ' +
      'must be above zero, with up to 3 decimal places.", "Choose a ' +
      'kitchen portion." or "Choose one of this item’s options, or Every ' +
      'Option."',
    type: ApiErrorResponse,
  })
  @ApiResponse(UNAUTHORISED)
  @ApiResponse(NOT_A_MANAGER)
  save(
    @CurrentStaff() actor: StaffPrincipal,
    @Param('menuItemId') menuItemId: string,
    @Body() request: SaveKitchenMappingRequest,
    @Req() httpRequest: Request,
  ): Promise<KitchenMappingResponse> {
    return this.mappings.save(
      actor,
      menuItemId,
      request,
      clientAddressOf(httpRequest),
    );
  }
}
