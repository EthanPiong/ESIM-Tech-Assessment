import {
  Body,
  ConflictException,
  Controller,
  Get,
  Module,
  Post,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import request from 'supertest';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { AppLogger } from '../src/common/logger/app-logger.service.js';

const echoSchema = z.object({ quantity: z.number().int().min(1) });

@Controller('probe')
class ProbeController {
  @Post('echo')
  echo(@Body({ schema: echoSchema }) body: z.infer<typeof echoSchema>) {
    return body;
  }

  @Get('conflict')
  conflict(): never {
    throw new ConflictException('requestId reused with different content');
  }

  @Get('crash')
  crash(): never {
    throw new Error('database password is hunter2');
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

describe('validation and error format', () => {
  let app: NestNodeApplication;
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, ProbeModule],
    }).compile();
    app = moduleRef.createNestApplication<NestNodeApplication>(
      new NodeAdapter(),
    );
    await app.init();
    errorLog = vi.spyOn(app.get(AppLogger).pino, 'error');
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    errorLog.mockClear();
  });

  it('passes a valid body through the Zod schema', async () => {
    const response = await request(app.getHttpServer())
      .post('/probe/echo')
      .send({ quantity: 3 });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ quantity: 3 });
  });

  it('rejects an invalid body with 400 and names the field', async () => {
    const response = await request(app.getHttpServer())
      .post('/probe/echo')
      .send({ quantity: 0 });
    expect(response.status).toBe(400);
    expect(response.body.statusCode).toBe(400);
    expect(JSON.stringify(response.body.message)).toContain('quantity');
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('keeps the message of a 409', async () => {
    const response = await request(app.getHttpServer()).get('/probe/conflict');
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      statusCode: 409,
      error: 'Conflict',
      message: 'requestId reused with different content',
    });
  });

  it('hides internal details of a 500 and logs it', async () => {
    const response = await request(app.getHttpServer()).get('/probe/crash');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
    });
    expect(JSON.stringify(response.body)).not.toContain('hunter2');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('answers unknown routes with the same shape', async () => {
    const response = await request(app.getHttpServer()).get('/nope');
    expect(response.status).toBe(404);
    expect(response.body.statusCode).toBe(404);
  });
});
