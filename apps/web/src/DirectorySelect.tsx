import { GraduationCap, Landmark } from 'lucide-react'
import { SelectMenu } from './SelectMenu'
import type { Named } from './types'

type Props = {
  label:'学院'|'专业'
  items?: (Named & {code?:string})[]
  value?: string
  disabled?: boolean
  change:(id?:string)=>void
}

export function DirectorySelect({label,items,value,disabled,change}:Props) {
  const choices = (items ?? []).map(item => ({ value:item.id, label:item.name, code:item.code }))
  return <SelectMenu icon={label === '学院' ? Landmark : GraduationCap} disabled={disabled}
    title={disabled ? '请先选择学院' : undefined} search={label} placeholder={'搜索'+label+'名称或代码'}
    value={value ?? ''} choices={[{value:'',label:(value ? '不选' : '选择')+label}, ...choices]} filtered={!!value}
    status={!items ? '正在加载'+label+'…' : !items.length ? '暂无可选'+label : undefined}
    onChange={id => change(id || undefined)}/>
}
