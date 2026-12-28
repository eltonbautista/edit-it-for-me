import { createContext } from 'react'

/**
 * Whether the side column's group around a component is open (like Vue's provide / inject). A component with no group
 * around it is in sight.
 */
export const GroupOpen = createContext(true)
