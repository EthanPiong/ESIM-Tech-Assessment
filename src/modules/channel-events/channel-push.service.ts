import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { withDeadline } from '../../common/async/with-deadline.js';
import { BackgroundTasks } from '../../common/background/background-tasks.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import type { Channel } from '../../generated/prisma/client.js';
import {
  CHANNEL_REGISTRY,
  type ChannelAdapter,
  type ChannelEvent,
  type ChannelRegistry,
} from '../channels/interfaces/channel-adapter.interface.js';
import { ChannelEventService } from './channel-event.service.js';
import { InvalidPushSignatureError } from '../channels/exceptions/invalid-push-signature.exception.js';

/** Used when an adapter does not say how to answer its pushes */
const DEFAULT_PUSH_ANSWER = { order: 'AFTER_WRITE', deadlineMs: 2500 } as const;

/**
 * One channel push. The adapter says when to answer: after the
 * write (Shopee, within its deadline) or before it (Lazada, 500 ms).
 */
@Injectable()
export class ChannelPushService {
  constructor(
    @Inject(CHANNEL_REGISTRY) private readonly channels: ChannelRegistry,
    private readonly events: ChannelEventService,
    private readonly background: BackgroundTasks,
    private readonly logger: AppLogger,
  ) {}

  async receive(
    channelName: string,
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): Promise<void> {
    const adapter = this.findPushAdapter(channelName);
    const events = this.parse(adapter, rawBody, headers);
    const work = () => this.handleAll(adapter.channel, events);
    const answer = adapter.pushAnswer ?? DEFAULT_PUSH_ANSWER;
    if (answer.order === 'BEFORE_WRITE') {
      // Missed failures here are picked up by the poll
      this.background.run('CHANNEL_EVENT', work);
      return;
    }
    try {
      // The write keeps going after the deadline; a repeat push is absorbed by the unique keys
      await withDeadline(work(), answer.deadlineMs);
    } catch (error) {
      this.logger.pino.error(
        { err: error, stage: 'CHANNEL_EVENT', channel: adapter.channel },
        'push not stored; answering non-2xx so the channel sends it again',
      );
      throw new ServiceUnavailableException('Push not stored, please retry');
    }
  }

  private parse(
    adapter: ChannelAdapter,
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): ChannelEvent[] {
    try {
      return adapter.parsePush!(rawBody, headers);
    } catch (error) {
      if (error instanceof InvalidPushSignatureError) {
        this.logger.pino.error(
          { stage: 'VERIFY_SIGNATURE', channel: adapter.channel },
          error.message,
        );
        throw new UnauthorizedException('Invalid push signature');
      }
      throw error;
    }
  }

  private async handleAll(
    channel: Channel,
    events: ChannelEvent[],
  ): Promise<void> {
    for (const event of events) await this.events.handle(channel, event);
  }

  private findPushAdapter(channelName: string): ChannelAdapter {
    const adapter = [...this.channels.values()].find(
      (candidate) =>
        candidate.channel.toLowerCase() === channelName.toLowerCase(),
    );
    if (!adapter?.parsePush)
      throw new NotFoundException(`No push endpoint for ${channelName}`);
    return adapter;
  }
}
