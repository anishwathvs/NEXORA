import { Module } from '@nestjs/common';
import { GithubService } from './github.service.js';

/**
 * GithubIntegrationModule — read-only GitHub REST access (pull-request
 * metadata and reviews) and URL parsing used for project registration and
 * migration evidence.
 */
@Module({
  providers: [GithubService],
  exports: [GithubService],
})
export class GithubIntegrationModule {}
