import { AnimatedQRService } from '../animatedQR';

describe('AnimatedQRService', () => {
  it.each([797, 798, 1000, 1001])(
    'round-trips a %i-byte payload through all returned frames',
    (size) => {
      const data = Array.from({ length: size }, (_, i) => i)
        .join(',')
        .slice(0, size);
      const { frames } = AnimatedQRService.encode(data);
      const decoder = AnimatedQRService.createDecoder();

      let state;
      for (const frame of frames) {
        state = AnimatedQRService.processFrame(decoder, frame);
      }

      expect(state?.isComplete).toBe(true);
      expect(state?.isSuccess).toBe(true);
      expect(state?.data).toBe(data);
    }
  );
});
