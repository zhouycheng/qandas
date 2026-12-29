/// <reference types="vite/client" />

declare module 'virtual:practice-core' {
  export function orderedItems(items: import('./practice/types').Item[]): import('./practice/types').Item[]
  export function gradeBlanks(question: import('./practice/types').Grading, values: string[]): boolean
  export function summary(items: import('./practice/types').Item[], changes: import('./practice/types').Item[]): import('./practice/types').Summary
}
