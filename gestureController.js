export const GESTURES = {
  IDLE: 'IDLE',
  DRAW: 'DRAW',
  ERASE: 'ERASE',
  CLEAR: 'CLEAR',
  MOVE: 'MOVE',
};

export class GestureController {
  constructor() {
    this.currentGesture = GESTURES.IDLE;
    this.lastGesture = GESTURES.IDLE;
    this.gestureStartTime = Date.now();

    this.candidateGesture = GESTURES.IDLE;
    this.candidateFrames = 0;
    this.lastDrawPoint = null;
  }

  _distance(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = ((a.z || 0) - (b.z || 0));
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  detectGesture(landmarks) {
    if (!landmarks || landmarks.length < 21) return GESTURES.IDLE;

    const palmWidth = this._distance(landmarks[5], landmarks[17]);
    const referenceWidth = Math.max(palmWidth, 0.08);

    const isFingerExtended = (tipIndex, pipIndex, mcpIndex) => {
      const tip = landmarks[tipIndex];
      const pip = landmarks[pipIndex];
      const mcp = landmarks[mcpIndex];

      const tipFromMcp = this._distance(tip, mcp);
      const pipFromMcp = this._distance(pip, mcp);
      const tipAbovePip = tip.y < pip.y - 0.008;

      return tipFromMcp > pipFromMcp * 1.08 || tipAbovePip;
    };

    const indexUp = isFingerExtended(8, 6, 5);
    const middleUp = isFingerExtended(12, 10, 9);
    const ringUp = isFingerExtended(16, 14, 13);
    const pinkyUp = isFingerExtended(20, 18, 17);

    const thumbTip = landmarks[4];
    const indexTip = landmarks[8];
    const pinchDistance = this._distance(thumbTip, indexTip);
    const normalizedPinch = pinchDistance / referenceWidth;

    // Pinch is normalized for hands at different distances from the camera.
    if (normalizedPinch < 0.27) {
      return GESTURES.ERASE;
    }

    // Fist detection is deliberate and requires all four fingers folded.
    if (!indexUp && !middleUp && !ringUp && !pinkyUp) {
      return GESTURES.CLEAR;
    }

    // Peace/Victory gesture belongs to MOVE only when both fingers are extended.
    if (indexUp && middleUp && !ringUp && !pinkyUp) {
      return GESTURES.MOVE;
    }

    // Pointing takes priority and tolerates minor ring/pinky misclassification.
    if (indexUp && !middleUp) {
      return GESTURES.DRAW;
    }

    return GESTURES.IDLE;
  }

  update(landmarks) {
    const detected = this.detectGesture(landmarks);

    if (detected === this.candidateGesture) {
      this.candidateFrames += 1;
    } else {
      this.candidateGesture = detected;
      this.candidateFrames = 1;
    }

    // Clear requires extra confirmation to avoid accidental canvas clears.
    const requiredFrames = detected === GESTURES.CLEAR ? 5
      : detected === GESTURES.IDLE ? 3
      : detected === GESTURES.DRAW ? 1
      : 2;

    if (this.candidateFrames >= requiredFrames && detected !== this.currentGesture) {
      this.lastGesture = this.currentGesture;
      this.currentGesture = detected;
      this.gestureStartTime = Date.now();
    }

    // Keep a confirmed gesture for a few frames if detection briefly becomes idle.
    if (detected === GESTURES.IDLE && this.candidateFrames < requiredFrames) {
      return this.currentGesture;
    }

    return this.currentGesture;
  }
}
