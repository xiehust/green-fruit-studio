/** 只写用到的。它自己没有带类型说明。 */
declare module 'sherpa-onnx-node' {
  interface Stream {
    acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void;
  }
  class OfflineRecognizer {
    constructor(config: object);
    createStream(): Stream;
    decode(stream: Stream): void;
    getResult(stream: Stream): { text: string; tokens: string[]; timestamps: number[] };
  }
  class SpeakerEmbeddingExtractor {
    constructor(config: object);
    createStream(): Stream;
    compute(stream: Stream, enableExternalBuffer: boolean): Float32Array;
  }
  const sherpa: {
    OfflineRecognizer: typeof OfflineRecognizer;
    SpeakerEmbeddingExtractor: typeof SpeakerEmbeddingExtractor;
  };
  export default sherpa;
}
