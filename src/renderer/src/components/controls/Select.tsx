import * as RadixSelect from '@radix-ui/react-select'
import { Icon } from '../Icon'
import './Select.css'

export interface SelectOption {
  value: string
  label: string
}

export interface SelectGroup {
  label: string
  options: SelectOption[]
}

/** A dropdown; options can sit under group headings. `label` is the name screen readers announce. */
export function Select({
  value,
  options,
  onChange,
  label,
  disabled,
  className
}: {
  value: string
  options: Array<SelectOption | SelectGroup>
  onChange: (value: string) => void
  label: string
  disabled?: boolean
  className?: string
}) {
  return (
    <RadixSelect.Root value={value} onValueChange={onChange} disabled={disabled}>
      <RadixSelect.Trigger className={className ? `select ${className}` : 'select'} aria-label={label}>
        <span className="select__value">
          <RadixSelect.Value />
        </span>
        <RadixSelect.Icon className="select__chevron">
          <Icon name="arrowDown" size={16} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content className="select__menu" position="popper" sideOffset={6} collisionPadding={12}>
          <RadixSelect.ScrollUpButton className="select__scroll">
            <Icon name="arrowUp" size={16} />
          </RadixSelect.ScrollUpButton>
          <RadixSelect.Viewport className="select__viewport">
            {options.map((entry, index) =>
              'options' in entry ? (
                <RadixSelect.Group key={entry.label}>
                  {index > 0 && <RadixSelect.Separator className="select__separator" />}
                  <RadixSelect.Label className="select__label">{entry.label}</RadixSelect.Label>
                  {entry.options.map(option => (
                    <SelectItem key={option.value} {...option} />
                  ))}
                </RadixSelect.Group>
              ) : (
                <SelectItem key={entry.value} {...entry} />
              )
            )}
          </RadixSelect.Viewport>
          <RadixSelect.ScrollDownButton className="select__scroll">
            <Icon name="arrowDown" size={16} />
          </RadixSelect.ScrollDownButton>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  )
}

function SelectItem({ value, label }: SelectOption) {
  return (
    <RadixSelect.Item className="select__item" value={value}>
      <RadixSelect.ItemText>{label}</RadixSelect.ItemText>
      <RadixSelect.ItemIndicator className="select__check">
        <Icon name="check" size={16} />
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  )
}
