import {
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ChannelPushService } from '../../modules/channel-events/channel-push.service.js';

/**
 * `POST /webhooks/channels/<channel>` for every channel with pushes.
 * Each channel's signature check and answer live in its adapter
 * (modules/channels/<name>/), so a new channel needs no change here.
 */
@Controller('webhooks/channels')
export class ChannelWebhookController {
  constructor(private readonly pushes: ChannelPushService) {}

  @Post(':channel')
  @HttpCode(200)
  receive(
    @Param('channel') channelName: string,
    @Req() request: RawBodyRequest<{ rawBody?: Buffer }>,
    @Headers() headers: Record<string, string | undefined>,
  ): Promise<void> {
    return this.pushes.receive(
      channelName,
      request.rawBody ?? Buffer.alloc(0),
      headers,
    );
  }
}
