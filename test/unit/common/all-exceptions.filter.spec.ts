import {
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { toErrorBody } from '../../../src/common/filters/all-exceptions.filter.js';

describe('toErrorBody', () => {
  it('keeps the details of a client error, such as warnings to confirm', () => {
    const body = toErrorBody(
      new ConflictException({ message: 'Not saved', warnings: ['W'] }),
    );
    expect(body).toEqual({
      statusCode: 409,
      error: 'ConflictException',
      message: 'Not saved',
      warnings: ['W'],
    });
  });

  it('never passes on the details of a server error', () => {
    const body = toErrorBody(
      new InternalServerErrorException({ message: 'boom', query: 'SELECT' }),
    );
    expect(body).not.toHaveProperty('query');
  });

  it('answers an unknown error without its message', () => {
    expect(toErrorBody(new Error('secret'))).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
    });
  });
});
