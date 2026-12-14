'use client';

import { useEffect } from 'react';
import { useCustomerSession } from '@/stores/customer-session';

export default function CustomerSessionHydrator() {
  const hydrateFromStorage = useCustomerSession((state) => state.hydrateFromStorage);

  useEffect(() => {
    hydrateFromStorage();
  }, [hydrateFromStorage]);

  return null;
}
