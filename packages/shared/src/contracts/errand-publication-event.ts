import type { ErrandRequestPublicationCommand } from './errand-request-publication';

export interface ErrandPublicationEvent {
  readonly mode: 'publish' | 'query';
  readonly command: ErrandRequestPublicationCommand;
}

export type ErrandPublicationEventResult =
  | { readonly status: 'succeeded'; readonly requestId: string; readonly objectId: string }
  | { readonly status: 'unknown'; readonly requestId: string }
  | { readonly status: 'rejected' | 'failed'; readonly requestId?: string; readonly code: string };
