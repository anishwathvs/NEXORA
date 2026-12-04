import type { UserRole } from '../../generated/prisma/client.js';

/** The authenticated principal attached to each request by JwtAuthGuard. */
export interface AuthUser {
  id: string;
  walletAddress: string;
  role: UserRole;
}

export interface JwtPayload {
  sub: string;
  wallet: string;
}
