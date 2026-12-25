// 三個曾被誤判的樣本：接在正確的框架輸出之後，畫面會顯示不同的顏色。CLI、離線 bundle 與 Explorer 共用，確認判定一致。
export const frameworkGaps = [
  { name: '專用別名', framework: 'tailwind-v4', css: '@theme { --background-color-accent: var(--pd-accent); }', variable: '--background-color-accent', list: 'elsewhere', pair: 'on-accent / accent', modes: ['dark', 'light'] },
  { name: '跳脫名稱', framework: 'shadcn', css: '.dark { \\2d -primary: #121212; }', variable: '--primary', list: 'unresolved', pair: 'primary-foreground / primary', modes: ['dark'] },
  { name: '圖層覆寫', framework: 'shadcn', css: '@layer base { .dark { --primary: #121212 !important; } }', variable: '--primary', list: 'elsewhere', pair: 'primary-foreground / primary', modes: ['dark'] },
] as const;
