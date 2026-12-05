-- Records which authority confirmed an event (real GitHub API, a stand-in, or the chain).
ALTER TABLE "Event" ADD COLUMN "verifiedVia" VARCHAR(255);
