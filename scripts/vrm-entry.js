// Entry point of vendor/three-vrm.min.js (bundled by scripts/copy-vendor.js):
// only the parts of three.js and three-vrm the pet window uses.
export {
  AmbientLight, Box3, DirectionalLight, Euler, Group, Object3D, PerspectiveCamera, Quaternion,
  Scene, Vector3, WebGLRenderer,
} from "three";
export { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
export { VRMLoaderPlugin, VRMSpringBoneCollider, VRMUtils } from "@pixiv/three-vrm";
export {
  VRMAnimationLoaderPlugin, createVRMAnimationHumanoidTracks, createVRMAnimationExpressionTracks,
} from "@pixiv/three-vrm-animation";
