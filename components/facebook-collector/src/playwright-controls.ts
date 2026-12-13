import type { ElementHandle, Page } from 'playwright';
import type { PostTarget } from './contracts.ts';
import { findCommentControl } from './facebook/controls.ts';

export class PlaywrightCommentControls {
  private acted: ElementHandle[] = [];
  private lastCount = 0;

  private page: Page;
  private target: PostTarget;
  private includeReplies: boolean;

  constructor(page: Page, target: PostTarget, includeReplies: boolean) {
    this.page = page;
    this.target = target;
    this.includeReplies = includeReplies;
  }

  async next(collected: number, allowLoading: boolean) {
    if (collected > this.lastCount) await this.dispose();
    this.lastCount = collected;
    const plan = await this.page.evaluateHandle(findCommentControl, {
      target: this.target, includeReplies: this.includeReplies, acted: this.acted, allowLoading,
    });
    try {
      const { kind, diagnostics } = await plan.evaluate(value => ({ kind: value.kind, diagnostics: value.diagnostics }));
      if (!kind) return { diagnostics, next: null };
      const element = (await plan.getProperty('element')).asElement();
      if (!element) return { diagnostics, next: null };
      this.acted.push(element);
      return { diagnostics, next: { kind, element } };
    } finally {
      await plan.dispose();
    }
  }

  async dispose() {
    await Promise.all(this.acted.map(element => element.dispose()));
    this.acted = [];
  }
}
