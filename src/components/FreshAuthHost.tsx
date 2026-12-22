import React from 'react';
import UnifiedAuthModal from './UnifiedAuthModal';
import { useFreshAuthPrompt } from '@/hooks/useFreshAuthPrompt';

export default function FreshAuthHost() {
  const { props } = useFreshAuthPrompt();
  return <UnifiedAuthModal {...props} />;
}
