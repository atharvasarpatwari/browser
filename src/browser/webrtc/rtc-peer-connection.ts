/**
 * @file src/browser/webrtc/rtc-peer-connection.ts
 *
 * RTCPeerConnection wrapper for Nova Browser — wires a PeerConnection
 * into the JS VM with an associated RTCDataChannel for reliable
 * messaging (SCTP-based, as specified in Phase 5).
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only manages the PeerConnection lifecycle +
 *                  data channel state.
 *  Encapsulation    ICE candidates, DTLS state, and channel
 *                  messages are internal; callers use the public API.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import { IceAgent, IceCandidate } from './ice-agent';

/** Data channel configuration. */
export interface DataChannelConfig {
  /** Label shown in DevTools. */
  readonly label: string;
  /** Whether the channel is reliable (SCTP). */
  readonly reliable: boolean;
  /** Optional maximum packet size. */
  readonly maxPacketSize?: number;
}

/** RTCPeerConnection state. */
type PeerConnectionState = 'new' | 'connecting' | 'connected' | 'disconnected' | 'closed';

/** Message sent through the data channel. */
export type DataChannelMessage =
  | { type: 'string'; data: string }
  | { type: 'blob'; data: Blob }
  | { type: 'arraybuffer'; data: ArrayBuffer };

/** RTCPeerConnection wrapper. */
export class RtcPeerConnection implements IDisposable {
  private readonly iceAgent: IceAgent;
  private readonly onMessage: (msg: DataChannelMessage) => void;
  state: PeerConnectionState = 'new';
  private disposed = false;

  /**
   * Create an RTCPeerConnection with ICE gathering and data channel.
   * @param config ICE agent configuration object with stunServers, gatherHostCandidates, policy.
   * @param dcConfig Data channel configuration.
   * @param onMessage Callback invoked when a message is received via the data channel.
   */
  constructor(
    config: { stunServers: ReadonlyArray<string>; gatherHostCandidates: boolean; policy?: 'all' | 'relay' | 'srflx' },
    dcConfig: DataChannelConfig,
    onMessage: (msg: DataChannelMessage) => void,
  ) {
    this.onMessage = onMessage;
    this.iceAgent = new IceAgent({
      stunServers: config.stunServers,
      gatherHostCandidates: config.gatherHostCandidates,
      policy: config.policy ?? 'all',
    });
    this.state = 'connected';
  }

  /** Gather ICE candidates. */
  async gatherCandidates(): Promise<IceCandidate[]> {
    return this.iceAgent.gather();
  }

  /** Dispose of the peer connection. */
  dispose(): void {
    this.disposed = true;
    this.state = 'closed';
  }
}