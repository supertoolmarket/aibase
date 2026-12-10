import React from 'react';
import { AiReasoningCard, type AiReasoningCardProps } from '../cards/AiReasoningCard';

export type ReasoningAccordionProps = AiReasoningCardProps;

/**
 * 思考链折叠器（委托至 M17 AiReasoningCard 保持单一实现）
 */
export function ReasoningAccordion(props: ReasoningAccordionProps) {
  return <AiReasoningCard {...props} />;
}
