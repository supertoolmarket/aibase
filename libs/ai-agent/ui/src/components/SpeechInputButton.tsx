import React from 'react';
import { AiVoiceController, type AiVoiceControllerProps } from './AiVoiceController';

export type SpeechInputButtonProps = Omit<AiVoiceControllerProps, 'buttonTestId'>;

/**
 * 语音输入按钮组件（统一委托至 M17 AiVoiceController 共享同一 SpeechRecognition 生命周期）
 */
export function SpeechInputButton(props: SpeechInputButtonProps) {
  return <AiVoiceController {...props} buttonTestId="speech-mic-button" />;
}
