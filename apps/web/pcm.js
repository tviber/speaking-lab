// The 16 kHz AudioContext resamples the device before this worklet.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.packet = new Int16Array(1024)
    this.offset = 0
  }
  process(inputs) {
    const channel = inputs[0]?.[0]
    if (channel) for (const sample of channel) {
      this.packet[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)))
      if (this.offset === this.packet.length) {
        this.port.postMessage(this.packet.buffer)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('microphone', Microphone)
