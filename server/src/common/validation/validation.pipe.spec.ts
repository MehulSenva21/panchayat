import { Type } from 'class-transformer';
import { IsInt, IsString, Min, ValidateNested } from 'class-validator';
import { AppException } from '../errors/app.exception';
import { createValidationPipe } from './validation.pipe';

class LineDto {
  @IsInt()
  @Min(0)
  amount: number;
}

class BodyDto {
  @IsString()
  title: string;

  @ValidateNested({ each: true })
  @Type(() => LineDto)
  lines: LineDto[];
}

describe('createValidationPipe', () => {
  const pipe = createValidationPipe();
  const metadata = { type: 'body' as const, metatype: BodyDto };

  it('returns a VALIDATION_FAILED error with flattened nested field paths', async () => {
    const error = (await pipe
      .transform({ title: 5, lines: [{ amount: -1 }] }, metadata)
      .catch((e: unknown) => e)) as AppException;

    expect(error).toBeInstanceOf(AppException);
    expect(error.getStatus()).toBe(400);
    const body = error.getResponse() as { code: string; details: { field: string }[] };
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.details.map((d) => d.field)).toEqual(['title', 'lines.0.amount']);
  });

  it('rejects unknown properties instead of silently dropping them', async () => {
    const error = (await pipe
      .transform({ title: 'ok', lines: [], isAdmin: true }, metadata)
      .catch((e: unknown) => e)) as AppException;
    const body = error.getResponse() as { details: { field: string }[] };
    expect(body.details).toEqual([{ field: 'isAdmin', errors: ['property isAdmin should not exist'] }]);
  });

  it('passes valid input through as a class instance', async () => {
    const value = (await pipe.transform({ title: 'ok', lines: [{ amount: 10 }] }, metadata)) as BodyDto;
    expect(value).toBeInstanceOf(BodyDto);
    expect(value.lines[0]).toBeInstanceOf(LineDto);
  });
});
