import { GestureController, GESTURES } from './gestureController';

/**
 * Control gestures for the secondary (non-dominant) hand.
 */
export const CONTROL_GESTURES = {
  IDLE: 'CTRL_IDLE',
  MOVE: 'CTRL_MOVE',
  SCALE: 'CTRL_SCALE',
  ROTATE: 'CTRL_ROTATE',
};

/**
 * Interprets gestures from two hands simultaneously.
 * Primary hand (right by default) → drawing gestures
 * Secondary hand (left by default) → control/transform gestures
 */
export class GestureInterpreter {
  constructor() {
    this.primaryController = new GestureController();

    // Secondary hand state
    this.controlGesture = CONTROL_GESTURES.IDLE;

    // Scale tracking: distance between thumb and index on secondary hand
    this.lastPinchDistance = null;

    // Rotate tracking: angle of the hand
    this.lastHandAngle = null;

    // Gesture and landmark smoothing prevent flickering and wrist jitter.
    this._lastControlGesture = CONTROL_GESTURES.IDLE;
    this._controlCandidate = CONTROL_GESTURES.IDLE;
    this._controlCandidateFrames = 0;
    this._idleFramesRequired = 4;
    this._primaryLandmark = null;
    this._controlLandmark = null;
  }

  /**
   * Process results from MediaPipe Hands.
   * @param {Object} results - MediaPipe results with multiHandLandmarks and multiHandedness
   * @returns {{ primary, secondary }} - Gesture data for both hands
   */
  interpret(results) {
    const output = {
      primary: {
        gesture: GESTURES.IDLE,
        landmark: null,      // Index fingertip (landmark 8)
        fingertips: [],
      },
      secondary: {
        gesture: CONTROL_GESTURES.IDLE,
        landmark: null,
        fingertips: [],
        pinchDelta: 0,       // Change in pinch distance (for scaling)
        angleDelta: 0,       // Change in wrist angle (for rotation)
      },
    };

    if (!results.multiHandLandmarks || results.multiHandLandmarks.length === 0) {
      this.lastPinchDistance = null;
      this.lastHandAngle = null;
      this._primaryLandmark = null;
      this._lastControlGesture = CONTROL_GESTURES.IDLE;
      this._controlCandidate = CONTROL_GESTURES.IDLE;
      this._controlCandidateFrames = 0;
      this._controlLandmark = null;
      return output;
    }

    // --- Assign roles based on handedness ---
    let primaryLandmarks = null;
    let secondaryLandmarks = null;

    if (results.multiHandLandmarks.length === 1) {
      // Only one hand: treat it as primary (drawing hand)
      primaryLandmarks = results.multiHandLandmarks[0];
      this.lastPinchDistance = null;
      this.lastHandAngle = null;
    } else if (results.multiHandLandmarks.length >= 2) {
      // Two hands detected: use handedness to assign roles
      const handedness = results.multiHandedness || [];

      let primaryIdx = 0;
      let secondaryIdx = 1;

      // MediaPipe's handedness labels can be mirrored depending on the source.
      // Prefer labels, with the user's right hand as primary and left hand as control.
      const primaryMatch = handedness.findIndex((item) => (item?.label || '') === 'Left');
      const secondaryMatch = handedness.findIndex((item) => (item?.label || '') === 'Right');

      if (primaryMatch !== -1 && secondaryMatch !== -1) {
        primaryIdx = primaryMatch;
        secondaryIdx = secondaryMatch;
      } else {
        // Fallback for incomplete handedness metadata.
        primaryIdx = 0;
        secondaryIdx = 1;
      }

      primaryLandmarks = results.multiHandLandmarks[primaryIdx];
      secondaryLandmarks = results.multiHandLandmarks[secondaryIdx];
    }

    // --- Process Primary Hand ---
    if (primaryLandmarks) {
      output.primary.gesture = this.primaryController.update(primaryLandmarks);
      this._primaryLandmark = this._smoothLandmark(this._primaryLandmark, primaryLandmarks[8]);
      output.primary.landmark = this._primaryLandmark;
      output.primary.fingertips = [4, 8, 12, 16, 20].map(i => this._smoothLandmark(null, primaryLandmarks[i]));
    }

    // --- Process Secondary Hand ---
    if (secondaryLandmarks) {
      const result = this._detectControlGesture(secondaryLandmarks);
      const rawGesture = result.gesture;

      // Gesture smoothing: require consecutive frames before a control gesture changes.
      if (rawGesture === this._controlCandidate) {
        this._controlCandidateFrames += 1;
      } else {
        this._controlCandidate = rawGesture;
        this._controlCandidateFrames = 1;
      }

      const requiredFrames = rawGesture === CONTROL_GESTURES.IDLE
        ? this._idleFramesRequired
        : 3;

      if (this._controlCandidateFrames >= requiredFrames) {
        this._lastControlGesture = rawGesture;
      } else if (rawGesture === CONTROL_GESTURES.IDLE) {
        result.gesture = this._lastControlGesture;
      } else {
        result.gesture = this._lastControlGesture;
      }

      this._controlLandmark = this._smoothLandmark(this._controlLandmark, secondaryLandmarks[8]);
      output.secondary.gesture = result.gesture;
      output.secondary.landmark = this._controlLandmark;
      output.secondary.fingertips = [4, 8, 12, 16, 20].map(i => secondaryLandmarks[i]);
      output.secondary.pinchDelta = result.pinchDelta;
      output.secondary.angleDelta = result.angleDelta;
    } else {
      this.lastPinchDistance = null;
      this.lastHandAngle = null;
      this._primaryLandmark = null;
      this._lastControlGesture = CONTROL_GESTURES.IDLE;
      this._controlCandidate = CONTROL_GESTURES.IDLE;
      this._controlCandidateFrames = 0;
      this._controlLandmark = null;
    }

    return output;
  }

  /**
   * Detect control gesture from secondary hand landmarks.
   */
  _detectControlGesture(landmarks) {
    const result = { gesture: CONTROL_GESTURES.IDLE, pinchDelta: 0, angleDelta: 0 };

    const distance = (a, b) => {
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const dz = ((a.z || 0) - (b.z || 0));
      return Math.sqrt(dx * dx + dy * dy + dz * dz);
    };

    const palmWidth = distance(landmarks[5], landmarks[17]);
    const referenceWidth = Math.max(palmWidth, 0.08);

    const isFingerExtended = (tipIndex, pipIndex, mcpIndex) => {
      const tip = landmarks[tipIndex];
      const pip = landmarks[pipIndex];
      const mcp = landmarks[mcpIndex];
      const tipFromMcp = distance(tip, mcp);
      const pipFromMcp = distance(pip, mcp);
      return tipFromMcp > pipFromMcp * 1.12 || tip.y < pip.y - 0.012;
    };

    const indexUp = isFingerExtended(8, 6, 5);
    const middleUp = isFingerExtended(12, 10, 9);
    const ringUp = isFingerExtended(16, 14, 13);
    const pinkyUp = isFingerExtended(20, 18, 17);

    const pinchDist = distance(landmarks[4], landmarks[8]) / referenceWidth;
    const handAngle = Math.atan2(
      landmarks[9].y - landmarks[0].y,
      landmarks[9].x - landmarks[0].x
    );

    if (pinchDist < 0.34) {
      result.gesture = CONTROL_GESTURES.SCALE;
      if (this.lastPinchDistance !== null) {
        const delta = pinchDist - this.lastPinchDistance;
        if (Math.abs(delta) < 0.08) result.pinchDelta = delta;
      }
      this.lastPinchDistance = pinchDist;
      this.lastHandAngle = null;
      return result;
    }
    this.lastPinchDistance = null;

    if (indexUp && middleUp && ringUp && pinkyUp) {
      result.gesture = CONTROL_GESTURES.ROTATE;
      if (this.lastHandAngle !== null) {
        let delta = handAngle - this.lastHandAngle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        if (Math.abs(delta) < 0.35) result.angleDelta = delta * 0.85;
      }
      this.lastHandAngle = handAngle;
      return result;
    }
    this.lastHandAngle = null;

    if (indexUp && middleUp && !ringUp && !pinkyUp) {
      result.gesture = CONTROL_GESTURES.MOVE;
      return result;
    }

    return result;
  }

  _smoothLandmark(previous, next) {
    if (!previous || !next) return next ? { x: next.x, y: next.y, z: next.z } : null;

    return {
      x: previous.x * 0.55 + next.x * 0.45,
      y: previous.y * 0.55 + next.y * 0.45,
      z: (previous.z || 0) * 0.55 + (next.z || 0) * 0.45,
    };
  }
}
