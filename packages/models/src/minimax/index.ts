/** MiniMax 的真实接口。会联网，只在服务器上用。现在只有配音，以后出图、出视频也放在这里。 */
export {
  type MinimaxAccess,
  openMinimaxKey,
  openMinimaxSpeech,
  readMinimaxAccess,
  type SpeechJobIdentity,
} from './open.ts';
export { checkMinimaxKey, createMinimaxSpeechVendor } from './speech.ts';
