import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean } from 'class-validator';

/** The text half of a spreadsheet upload, beside the file. */
export class BulkUploadRequest {
  @ApiProperty({
    description:
      'False checks the file and answers what it would do, saving nothing. ' +
      'True saves it, all or nothing.',
  })
  // Multipart fields arrive as text.
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean({ message: 'save must be true or false.' })
  save!: boolean;
}

export class UploadProblemResponse {
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'The spreadsheet row, as the spreadsheet numbers it; null when the ' +
      'problem is with the whole file.',
  })
  row!: number | null;

  @ApiProperty({ example: 'Jolof Rice is not a kitchen stock item.' })
  message!: string;
}

/** What an uploaded spreadsheet did, or would do. */
export class BulkUploadResponse {
  @ApiProperty({ description: 'True once saved; false for a check.' })
  saved!: boolean;

  @ApiProperty({
    type: UploadProblemResponse,
    isArray: true,
    description: 'Anything here means nothing was, or can be, saved.',
  })
  problems!: UploadProblemResponse[];

  @ApiProperty({
    type: String,
    isArray: true,
    description: 'The stock items added, or the dishes given a recipe.',
  })
  added!: string[];

  @ApiProperty({
    type: String,
    isArray: true,
    description:
      'The stock items whose units changed, or the dishes whose recipe was ' +
      'replaced.',
  })
  changed!: string[];

  @ApiProperty({ description: 'How many are already exactly as in the file.' })
  unchanged!: number;
}
