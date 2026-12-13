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

  async next(collected: number) {
    if (collected > this.lastCount) await this.dispose();
    this.lastCount = collected;
    const plan = await this.page.evaluateHandle(findCommentControl, {
      target: this.target, includeReplies: this.includeReplies, acted: this.acted,
    });
    try {
      const kind = await plan.evaluate(value => value?.kind);
      if (!kind) return null;
      const element = (await plan.getProperty('element')).asElement();
      if (!element) return null;
      this.acted.push(element);
      return { kind, element };
    } finally {
      await plan.dispose();
    }
  }

  async dispose() {
    await Promise.all(this.acted.map(element => element.dispose()));
    this.acted = [];
  }
}
