import type {
  ConnectionEntity,
  ConnectorAccount,
  PublishPayload,
  PublishResult,
  RefreshOutcome,
  RevokeOutcome,
  SyncOutcome,
  TokenContext,
} from "./types";

/**
 * Port of App\Contracts\MetaConnector (legacy methods: accounts, sync, refresh, publish)
 * plus token revocation where supported. Implementations do HTTP + decision logic only;
 * the connection service handles DB persistence, encryption and audit logs.
 */
export interface MetaConnector {
  accounts(kind: string): Promise<ConnectorAccount[]>;
  sync(connection: ConnectionEntity, tokens: TokenContext): Promise<SyncOutcome>;
  refresh(connection: ConnectionEntity, tokens: TokenContext): Promise<RefreshOutcome>;
  publish(connection: ConnectionEntity, tokens: TokenContext, payload: PublishPayload): Promise<PublishResult>;
  revoke(connection: ConnectionEntity, tokens: TokenContext): Promise<RevokeOutcome>;
}

/** Port of App\Contracts\TikTokConnector. */
export interface TikTokConnector {
  accounts(): Promise<ConnectorAccount[]>;
  sync(connection: ConnectionEntity, tokens: TokenContext): Promise<SyncOutcome>;
  refresh(connection: ConnectionEntity, tokens: TokenContext): Promise<RefreshOutcome>;
  publish(connection: ConnectionEntity, tokens: TokenContext, payload: PublishPayload): Promise<PublishResult>;
  revoke(connection: ConnectionEntity, tokens: TokenContext): Promise<RevokeOutcome>;
}
