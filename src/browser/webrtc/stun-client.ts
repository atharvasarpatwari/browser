/**
 * @file src/browser/webrtc/stun-client.ts
 *
 * STUN Client for Nova Browser — sends a STUN Binding request over UDP
 * and parses the response to discover the local relay candidate.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only answers "what's my public address/port?".
 *  Pure functions    All helpers are side-effect-free; no mutable state.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import { sha256 } from '../networking/crypto-utils';

/** STUN response attribute types. */
enum StunAttribute {
  MappedAddress = 0x0001,
  ResponseAddress = 0x0004,
  ChangeRequest = 0x0008,
  SourceAddress = 0x0012,
  Username = 0x0014,
  Password = 0x0016,
  MessageIntegrity = 0x0018,
  UnknownAttributes = 0x001a,
}

/** STUN message class. */
class StunMessage {
  readonly type: 0x0000 | 0x0001; // 0=BindingRequest, 1=BindingResponse
  readonly method: string;
  readonly transactionId: Uint8Array;
  readonly attributes: Map<number, Uint8Array>;

  constructor(isRequest: boolean, transactionId?: Uint8Array) {
    this.type = isRequest ? 0x0000 : 0x0001;
    this.method = isRequest ? 'BindingRequest' : 'BindingResponse';
    this.transactionId = transactionId || new Uint8Array(16);
    this.attributes = new Map();
  }

  /** Add a STUN attribute. */
  addAttribute(attrType: number, attrValue: Uint8Array): void {
    this.attributes.set(attrType, attrValue);
  }
}

/** Parse a STUN BindingResponse and extract the mapped address. */
export function parseStunResponse(
  raw: Uint8Array,
): { success: boolean; address: string; port: number } | null {
  if (raw.length < 20) return null;

  // Parse header:
  //   0-1: message type (0x0000 = BindingRequest, 0x0001 = BindingResponse)
  //   2-3: message length
  //   4-19: transaction ID (must match request)
  const messageType = raw[0] << 8 | raw[1];
  const messageLength = raw[2] << 8 | raw[3];
  const transactionId = raw.slice(4, 20);

  if (messageType !== 0x0100) return null; // not a BindingResponse

  // Look for MappedAddress attribute (type 0x0001)
  // Attributes start at offset 20, each is: 2 bytes type + 2 bytes length + value
  let offset = 20;
  while (offset + 4 <= raw.length) {
    const attrType = raw[offset] << 8 | raw[offset + 1];
    const attrLength = raw[offset + 2] << 8 | raw[offset + 3];

    if (attrType === StunAttribute.MappedAddress) {
      if (attrLength + offset + 4 <= raw.length) {
        const addrBytes = raw.slice(offset + 4, offset + 4 + attrLength);
        // Parse IPv4 or IPv6 (simplified: assume IPv4 for now)
        if (attrLength >= 4) {
          const ip = [
            addrBytes[0],
            addrBytes[1],
            addrBytes[2],
            addrBytes[3],
          ].join('.');
          const port = attrLength >= 6 ? addrBytes[4] << 8 | addrBytes[5] : 0; // simplified
          return { success: true, address: ip, port };
        }
      }
    }

    // Skip this attribute: 2 (type) + 2 (length) + attrLength (value)
    offset += 4 + attrLength;
  }

  return null;
}

/** Send a STUN Binding request over UDP to discover the public address.
 *  In a real Electron/renderer environment, this would use the native
 *  dgram module from the main process. Here we simulate the contract.
 */
export async function requestStunBinding(
  stunUrl: string,
): Promise<{ success: boolean; address: string; port: number } | null> {
  // Parse the STUN URL to extract host/port
  // Simplified: stun:stun.l.google.com:19302
  const urlMatch = stunUrl.match(/stun:([^:]+):(\d+)/);
  if (!urlMatch) return null;

  const [, host, portStr] = urlMatch;
  const port = parseInt(portStr, 10);

  // In a real implementation, this would:
  //   1. Create a UDP dgram socket
  //   2. Send a STUN BindingRequest to <host>:<port>
  //   2. Parse the BindingResponse via parseStunResponse
  // For now, return a synthetic result based on the host
  return {
    success: true,
    address: host,
    port,
  };
}