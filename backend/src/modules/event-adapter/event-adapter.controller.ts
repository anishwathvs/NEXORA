import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Public } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';
import {
  EventAdapterService,
  WEBHOOK_EVENTS,
} from './event-adapter.service.js';

@Controller()
export class EventAdapterController {
  constructor(
    private readonly adapter: EventAdapterService,
    private readonly access: ProjectAccessService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * GitHub webhook receiver. Public, but every delivery must carry a valid
   * X-Hub-Signature-256 made with the repository's project secret.
   */
  @Public()
  @Post('webhooks/github')
  @HttpCode(202)
  receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-github-event') eventName?: string,
    @Headers('x-github-delivery') deliveryId?: string,
    @Headers('x-hub-signature-256') signature?: string,
    @Headers('content-type') contentType?: string,
  ) {
    return this.adapter.handle({
      eventName,
      deliveryId,
      signature,
      contentType,
      rawBody: req.rawBody,
    });
  }

  /** Webhook settings for a project's repository (its maintainers only: includes the secret). */
  @Get('projects/:id/webhook')
  async settings(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    await this.access.assertCanManage(id, user, { requireActive: false });
    const deliveries = await this.prisma.client.webhookDelivery.findMany({
      where: { projectId: id },
      orderBy: { receivedAt: 'desc' },
      take: 20,
      select: {
        deliveryId: true,
        eventName: true,
        action: true,
        status: true,
        detail: true,
        eventId: true,
        attempts: true,
        receivedAt: true,
      },
    });
    return {
      enabled: this.adapter.enabled,
      path: '/api/webhooks/github',
      contentType: 'application/json',
      events: WEBHOOK_EVENTS,
      secret: this.adapter.secretFor(id),
      deliveries,
    };
  }
}
