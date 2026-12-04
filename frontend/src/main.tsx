import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { router } from './app/router'
import { AuthProvider } from './lib/auth/AuthProvider'
import { WalletProvider } from './lib/chain/WalletProvider'
import { createQueryClient } from './lib/queryClient'
import './index.css'

const queryClient = createQueryClient()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <WalletProvider>
          <RouterProvider router={router} />
        </WalletProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
)
