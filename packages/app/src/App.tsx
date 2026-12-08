import React, { useMemo } from 'react';
import { AdminApp, type AdminAppProps, TooltipProvider } from '@supertoolmarket/admin-ui';
import { extensions as autoExtensions } from 'virtual:admin-extensions';

export type { AdminAppProps as AppProps };

export default function App(props: AdminAppProps = {}) {
  const mergedExtensions = useMemo(() => [
    ...autoExtensions,
    ...(props.customExtensions || []),
  ], [props.customExtensions]);

  return (
    <TooltipProvider delayDuration={100}>
      <AdminApp {...props} customExtensions={mergedExtensions} />
    </TooltipProvider>
  );
}
