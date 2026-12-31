/** 听写和认声音用的三个文件，放在同一个目录里。安装的程序也用它，所以不导入别的。 */
export const EAR_MODELS = {
  words: 'words.onnx',
  tokens: 'words-tokens.txt',
  voice: 'voice.onnx',
} as const;
