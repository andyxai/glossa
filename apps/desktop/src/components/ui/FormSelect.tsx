import type { ComponentPropsWithRef } from 'react'
import { ChevronDownIcon } from '../icons'
import './form-select.css'

export function FormSelect(props: ComponentPropsWithRef<'select'>) {
  return (
    <span className="ui-form-select">
      <select {...props} />
      <ChevronDownIcon width={14} height={14} aria-hidden="true" />
    </span>
  )
}
