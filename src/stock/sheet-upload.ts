import {
  applyDecorators,
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import {
  UPLOAD_FIELD,
  UPLOAD_MAX_BYTES,
  UPLOAD_MISSING_MESSAGE,
  UPLOAD_TOO_LARGE_MESSAGE,
} from './stock-messages';

/** Held in memory, and cut off past the cap (see `photo-upload.ts`). */
const MulterSheet = FileInterceptor(UPLOAD_FIELD, {
  limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 4 },
});

/** The bytes of an uploaded spreadsheet; its name and type are never read. */
export interface UploadedSheet {
  buffer: Buffer;
}

/** The upload of one spreadsheet, whose size refusal is staff's own words. */
@Injectable()
export class SheetUploadInterceptor implements NestInterceptor {
  private readonly multer = new MulterSheet();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await this.multer.intercept(context, next);
    } catch (error: unknown) {
      if (error instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException(UPLOAD_TOO_LARGE_MESSAGE);
      }

      throw error;
    }
  }
}

/** A spreadsheet upload route: the interceptor and its documented body. */
export function SheetUpload(): MethodDecorator {
  return applyDecorators(
    UseInterceptors(SheetUploadInterceptor),
    ApiConsumes('multipart/form-data'),
    ApiBody({
      schema: {
        type: 'object',
        properties: {
          [UPLOAD_FIELD]: {
            type: 'string',
            format: 'binary',
            description: 'A CSV file, 1MB or smaller, with the headings.',
          },
          save: {
            type: 'boolean',
            description: 'False to check the file only; true to save it.',
          },
        },
        required: [UPLOAD_FIELD, 'save'],
      },
    }),
  );
}

/** The file's bytes, or 400 when none was sent. */
export function sheetBytes(file: UploadedSheet | undefined): Buffer {
  if (file === undefined || file.buffer.length === 0) {
    throw new BadRequestException(UPLOAD_MISSING_MESSAGE);
  }

  return file.buffer;
}
