import { PostHog } from 'posthog-node';
import { getConfig } from './config.mjs';
import { IS_PRODUCTION } from './constants.mjs';

const POSTHOG_API_KEY = 'phc_bQjmPYXmbl76j8gW289Qj9XILuu1STRnIfgCSKlxdgu';
const POSTHOG_HOST = 'https://us.i.posthog.com';

type EventType = {
  event: string;
  properties?: Record<string, any>;
};

class PostHogClient {
  private installId: string;
  private client: PostHog;

  constructor(config: { installId: string }) {
    this.installId = config.installId;
    this.client = new PostHog(POSTHOG_API_KEY, { host: POSTHOG_HOST });
  }

  private get analyticsEnabled(): boolean {
    // Default OFF in the fork: the hardcoded key above is upstream Srcbook's
    // PostHog project, so events would ship to a third party. Opt back in
    // explicitly (with your own key) via SRCBOOK_ENABLE_ANALYTICS=true.
    const enabled = process.env.SRCBOOK_ENABLE_ANALYTICS || '';
    return enabled.toLowerCase() === 'true';
  }

  private get isEnabled(): boolean {
    return this.analyticsEnabled && IS_PRODUCTION;
  }

  public capture(event: EventType): void {
    if (!this.isEnabled) {
      return;
    }

    this.client.capture({ ...event, distinctId: this.installId });
  }

  public shutdown() {
    this.client.shutdown();
  }
}

export const posthog = new PostHogClient(await getConfig());
