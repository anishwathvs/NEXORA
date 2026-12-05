import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Req,
  ServiceUnavailableException,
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
    return this.describe(id);
  }

  /**
   * Issues a new webhook secret for the project (its maintainers only). The
   * old secret stops working at once; the repository's webhook must be
   * updated with the new one.
   */
  @Post('projects/:id/webhook/rotate-secret')
  @HttpCode(200)
  async rotateSecret(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    await this.access.assertCanManage(id, user, { requireActive: false });
    if (!this.adapter.enabled)
      throw new ServiceUnavailableException(
        'GitHub webhooks are not configured on this server (GITHUB_WEBHOOK_SECRET)',
      );
    await this.adapter.rotateSecret(id, user.id);
    return this.describe(id);
  }

  private async describe(id: string) {
    const [project, deliveries] = await Promise.all([
      this.prisma.client.project.findUniqueOrThrow({
        where: { id },
        select: { id: true, webhookSecretVersion: true },
      }),
      this.prisma.client.webhookDelivery.findMany({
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
      }),
    ]);
    return {
      enabled: this.adapter.enabled,
      path: '/api/webhooks/github',
      contentType: 'application/json',
      events: WEBHOOK_EVENTS,
      secret: this.adapter.secretFor(project),
      secretVersion: project.webhookSecretVersion,
      deliveries,
    };
  }
}
