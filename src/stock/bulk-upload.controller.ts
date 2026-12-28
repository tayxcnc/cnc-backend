import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentStaff } from '../auth/decorators/current-staff.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CncStaffGuard } from '../auth/guards/cnc-staff.guard';
import type { StaffPrincipal } from '../auth/staff-principal';
import { clientAddressOf } from '../common/client-address';
import { sendCsvFile } from '../common/csv';
import { ApiErrorResponse } from '../common/dto/api-error.response';
import { BulkUploadService } from './bulk-upload.service';
import { BulkUploadRequest, BulkUploadResponse } from './dto/bulk-upload.dto';
import { SheetUpload, sheetBytes, type UploadedSheet } from './sheet-upload';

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

const BAD_FILE = {
  status: 400,
  description: '"Choose a CSV file to upload."',
  type: ApiErrorResponse,
} as const;

const TOO_LARGE = {
  status: 413,
  description: '"The file must be 1MB or smaller."',
  type: ApiErrorResponse,
} as const;

const UPLOAD_DESCRIPTION =
  'With `save` false, checks the file and answers what it would do. With ' +
  '`save` true, saves it all, or nothing when any row has a problem (then ' +
  '`saved` is false and `problems` says what to put right, by row).';

/**
 * Bulk upload of kitchen stock items and recipes (the founder's new fixes of
 * 2026-12-28). Managers only, as adding one of either is.
 */
@ApiTags('Stock & Requests')
@ApiBearerAuth()
@UseGuards(CncStaffGuard)
@Roles()
@Controller('staff/stock/uploads')
export class BulkUploadController {
  constructor(private readonly uploads: BulkUploadService) {}

  @Get('items/template')
  @ApiProduces('text/csv')
  @ApiOperation({
    operationId: 'staffStockItemsTemplate',
    summary: 'The stock items template, holding today’s kitchen items',
  })
  @ApiResponse({ status: 200, description: 'A CSV file.' })
  @ApiResponse(UNAUTHORISED)
  @ApiResponse(NOT_A_MANAGER)
  async stockItemsTemplate(
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    return sendCsvFile(response, await this.uploads.stockItemsTemplate());
  }

  @Get('recipes/template')
  @ApiProduces('text/csv')
  @ApiOperation({
    operationId: 'staffRecipesTemplate',
    summary: 'The recipes template, listing every dish and option',
  })
  @ApiResponse({ status: 200, description: 'A CSV file.' })
  @ApiResponse(UNAUTHORISED)
  @ApiResponse(NOT_A_MANAGER)
  async recipesTemplate(
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    return sendCsvFile(response, await this.uploads.recipesTemplate());
  }

  @Post('items')
  @HttpCode(HttpStatus.OK)
  @SheetUpload()
  @ApiOperation({
    operationId: 'staffStockItemsUpload',
    summary: 'Add or change kitchen stock items from a spreadsheet',
    description: UPLOAD_DESCRIPTION,
  })
  @ApiResponse({ status: 200, type: BulkUploadResponse })
  @ApiResponse(BAD_FILE)
  @ApiResponse(UNAUTHORISED)
  @ApiResponse(NOT_A_MANAGER)
  @ApiResponse(TOO_LARGE)
  uploadStockItems(
    @CurrentStaff() actor: StaffPrincipal,
    @UploadedFile() file: UploadedSheet | undefined,
    @Body() request: BulkUploadRequest,
    @Req() httpRequest: Request,
  ): Promise<BulkUploadResponse> {
    return this.uploads.uploadStockItems(
      actor,
      sheetBytes(file),
      request.save,
      clientAddressOf(httpRequest),
    );
  }

  @Post('recipes')
  @HttpCode(HttpStatus.OK)
  @SheetUpload()
  @ApiOperation({
    operationId: 'staffRecipesUpload',
    summary: 'Add or replace recipes from a spreadsheet',
    description: UPLOAD_DESCRIPTION,
  })
  @ApiResponse({ status: 200, type: BulkUploadResponse })
  @ApiResponse(BAD_FILE)
  @ApiResponse(UNAUTHORISED)
  @ApiResponse(NOT_A_MANAGER)
  @ApiResponse(TOO_LARGE)
  uploadRecipes(
    @CurrentStaff() actor: StaffPrincipal,
    @UploadedFile() file: UploadedSheet | undefined,
    @Body() request: BulkUploadRequest,
    @Req() httpRequest: Request,
  ): Promise<BulkUploadResponse> {
    return this.uploads.uploadRecipes(
      actor,
      sheetBytes(file),
      request.save,
      clientAddressOf(httpRequest),
    );
  }
}
