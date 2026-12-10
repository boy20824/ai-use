export interface NavItem {
  to: string
  label: string
  mobileLabel?: string
  mark: string
  sysadminOnly?: boolean
  managerOnly?: boolean
}

export const mainNav: NavItem[] = [
  { to: '/', label: '總覽', mark: 'overview' },
  { to: '/categories', label: '案件範本', mark: 'documents' },
  { to: '/templates', label: '範本庫', mark: 'folder' },
  { to: '/fields', label: '欄位字典', mark: 'documents', managerOnly: true },
  { to: '/image-splitter', label: '詐騙訊息切割截圖', mobileLabel: '截圖切割', mark: 'documents' },
  { to: '/feedback', label: '留言板', mark: 'feedback' },
  { to: '/members', label: '會員管理', mark: 'members', sysadminOnly: true },
]
