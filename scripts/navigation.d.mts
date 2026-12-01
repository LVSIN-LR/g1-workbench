import type { IncomingMessage, ServerResponse } from 'node:http';

export function createNavigationGateway(options?: {
  records?: string;
  pcd?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): {
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean>;
};
