/** MiniMax 的真实接口。会联网，只在服务器上用。现在有配音和出图，以后出视频也放在这里。 */
export { createMinimaxImageVendor } from './image.ts';
export {
  type MinimaxAccess,
  openMinimaxKey,
  openMinimaxSpeech,
  readMinimaxAccess,
  type SpeechJobIdentity,
} from './open.ts';
export { checkMinimaxKey, createMinimaxSpeechVendor } from './speech.ts';
