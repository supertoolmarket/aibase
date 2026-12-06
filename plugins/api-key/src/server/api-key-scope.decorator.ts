import { SetMetadata } from '@nestjs/common';

export const API_KEY_SCOPES_KEY = 'API_KEY_SCOPES_KEY';

export const RequireApiScope = (...scopes: string[]) => SetMetadata(API_KEY_SCOPES_KEY, scopes);
