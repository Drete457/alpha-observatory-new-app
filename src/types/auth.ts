import type { DefaultSession } from 'next-auth'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      email: string
      full_name: string
      role_id: string
      status: 'active' | 'inactive' | 'suspended'
      permissions: string[]
    } & DefaultSession['user']
  }
}

export {}
