import { Module } from '@nestjs/common';
import { OverviewController } from './overview.controller.js';
import { OverviewService } from './overview.service.js';

/** OverviewModule — read-only dashboard aggregates. */
@Module({ controllers: [OverviewController], providers: [OverviewService] })
export class OverviewModule {}
