import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const sourceRoot =
  process.env.G1_MODEL_SOURCE ||
  (existsSync(resolve(root, 'model/g1_29dof_mode_15.urdf'))
    ? resolve(root, 'model')
    : resolve(
        root,
        '../../LSR/wild-humanoid-lab/common/robot_models/g1_mode15_retrofit_20261016_v001/official',
      ));
export const modelFile = 'g1_29dof_mode_15.urdf';
export const upstream = {
  repository: 'https://github.com/unitreerobotics/unitree_ros',
  commit: '5994d4faef0a9cadd3287f8de0199a67eeb2a259',
  path: 'robots/g1_description/g1_29dof_mode_15.urdf',
};
