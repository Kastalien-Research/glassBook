import { PostHog } from 'posthog-node';
import { getConfig } from './config.mjs';
import { IS_PRODUCTION } from './constants.mjs';

type EventType = {
  event: string;
  properties?: Record<string, any>;
};

class PostHogClient {
  private installId: string;
  private client: PostHog | null;

  constructor(config: { installId: string }) {
    this.installId = config.installId;
    // Analytics in the fork require a user-owned destination. Upstream
    // Srcbook's hardcoded project key is gone; setting SRCBOOK_POSTHOG_API_KEY
    // is the opt-in, and without it no client exists and nothing ever sends.
    const apiKey = process.env.SRCBOOK_POSTHOG_API_KEY || '';
    const host = process.env.SRCBOOK_POSTHOG_HOST || 'https://us.i.posthog.com';
    this.client = apiKey !== '' ? new PostHog(apiKey, { host }) : null;
  }

  public capture(event: EventType): void {
    if (this.client === null || !IS_PRODUCTION) {
      return;
    }

    this.client.capture({ ...event, distinctId: this.installId });
  }

  public shutdown() {
    this.client?.shutdown();
  }
}

export const posthog = new PostHogClient(await getConfig());
