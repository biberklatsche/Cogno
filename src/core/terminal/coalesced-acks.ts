/**
 * Acknowledges parsed output, coalesced per microtask. Chunks arrive and are
 * parsed in sequence order, so the newest parsed sequence number
 * acknowledges everything before it; xterm runs the parse callbacks of one
 * time slice synchronously, so a slice costs one acknowledgement however many
 * chunks it parsed.
 */
export class CoalescedAcks {
  private _lastParsedSeq = -1;
  private _lastAckedSeq = -1;
  private _scheduled = false;
  private _stopped = false;

  constructor(private readonly _ack: (seq: number) => void) {}

  /** A new output stream counts its chunks from 0 again. */
  restart(): void {
    this._lastParsedSeq = -1;
    this._lastAckedSeq = -1;
  }

  /** Every chunk up to and including `seq` is parsed. */
  parsed(seq: number): void {
    if (seq <= this._lastParsedSeq) return;
    this._lastParsedSeq = seq;
    if (this._scheduled) return;
    this._scheduled = true;
    queueMicrotask(() => {
      this._scheduled = false;
      if (this._stopped || this._lastParsedSeq <= this._lastAckedSeq) return;
      this._lastAckedSeq = this._lastParsedSeq;
      this._ack(this._lastAckedSeq);
    });
  }

  /** Acknowledges nothing any more. */
  stop(): void {
    this._stopped = true;
  }
}
