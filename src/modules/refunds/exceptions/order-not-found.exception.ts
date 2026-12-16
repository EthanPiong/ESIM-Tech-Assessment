import { NotFoundException } from '@nestjs/common';

export class OrderNotFoundError extends NotFoundException {}
