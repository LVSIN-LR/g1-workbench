import { Quaternion, Vector3 } from 'three';

const zUpToYUp = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);

/** The URDF mesh coordinates stay Z-up. Rotate the measured body into its IMU world first,
 * then rotate that world into the Y-up display. Unitree sends wxyz, Three.js takes xyzw. */
export function setSceneOrientation(target: Quaternion, wxyz?: [number, number, number, number]) {
  if (!wxyz) return target.copy(zUpToYUp);
  const [w, x, y, z] = wxyz;
  return target.set(x, y, z, w).premultiply(zUpToYUp);
}
