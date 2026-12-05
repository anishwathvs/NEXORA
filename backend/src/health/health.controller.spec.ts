import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller.js';
import { PrismaService } from '../prisma/prisma.service.js';

describe('HealthController', () => {
  async function createController(
    status: Awaited<ReturnType<PrismaService['getStatus']>>,
  ) {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: PrismaService,
          useValue: { getStatus: vi.fn().mockResolvedValue(status) },
        },
      ],
    }).compile();
    return moduleRef.get(HealthController);
  }

  it('reports degraded when the database is not configured', async () => {
    const controller = await createController({
      configured: false,
      reachable: false,
    });
    const result = await controller.check();
    expect(result.status).toBe('degraded');
    expect(result.database).toEqual({ configured: false, reachable: false });
  });

  it('reports ok when the database is reachable', async () => {
    const controller = await createController({
      configured: true,
      reachable: true,
    });
    const result = await controller.check();
    expect(result.status).toBe('ok');
    expect(result.service).toBe('nexora-backend');
  });

  it('is live without asking the database', async () => {
    const controller = await createController({
      configured: false,
      reachable: false,
    });
    expect(controller.live()).toEqual({ status: 'ok' });
  });

  it('is ready only when the database answers', async () => {
    await expect(
      (await createController({ configured: false, reachable: false })).ready(),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Database not configured',
    });
    await expect(
      (await createController({ configured: true, reachable: false })).ready(),
    ).rejects.toMatchObject({ status: 503, message: 'Database unreachable' });
    await expect(
      (await createController({ configured: true, reachable: true })).ready(),
    ).resolves.toEqual({ status: 'ready' });
  });
});
