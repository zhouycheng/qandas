import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider } from '@arco-design/web-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import '@arco-design/web-react/dist/css/arco.css'
import App from './App'
import { GatewayProvider } from './gateways/gateway-context'
import { HttpAdminContentGateway } from './gateways/http-admin-gateway'
import './styles.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 10_000 },
    mutations: { retry: false },
  },
})

const gateway = new HttpAdminContentGateway(import.meta.env.VITE_API_BASE_URL || '')

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider componentConfig={{ Table: { border: false } }} tablePagination={{ hideOnSinglePage: true, showTotal: true, size: 'small' }}>
      <QueryClientProvider client={queryClient}>
        <GatewayProvider gateway={gateway}>
          <BrowserRouter basename={import.meta.env.BASE_URL}>
            <App />
          </BrowserRouter>
        </GatewayProvider>
      </QueryClientProvider>
    </ConfigProvider>
  </React.StrictMode>,
)
