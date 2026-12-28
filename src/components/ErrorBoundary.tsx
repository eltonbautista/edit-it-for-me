import { Component } from 'react'
import type { ReactNode } from 'react'
import { messageOf } from '../core/messageOf'

/**
 * Catches a component that throws while drawing (like Vue's onErrorCaptured), in place of a blank page. It sits inside
 * the ProjectProvider, which lives on: what is waiting to be written still is, and closing still asks while it is not.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }

  static getDerivedStateFromError(error: unknown) {
    return { error: messageOf(error) }
  }

  render() {
    if (this.state.error === null) return this.props.children
    return (
      <div className="banner" role="alert">
        <p>
          Something went wrong on this screen: {this.state.error}. Your edit is still held and goes on being saved. Wait a
          moment, then reload the page; if something could not be saved, the browser asks before it reloads.
        </p>
        <div className="banner__actions">
          <button type="button" className="btn" onClick={() => window.location.reload()}>Reload</button>
        </div>
      </div>
    )
  }
}
