/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const diffMarkerSelector = '.code-line-diff-added, .code-line-diff-deleted, .code-line-diff-modified, .diff-change-indicator-deletion';

interface DiffOverviewRulerMarker {
	readonly className: string;
	top: number;
	height: number;
}

export class DiffOverviewRuler {
	readonly #element: HTMLDivElement;
	readonly #resizeObserver: ResizeObserver;
	#isDisposed = false;

	constructor() {
		this.#element = document.createElement('div');
		this.#element.className = 'diff-overview-ruler';
		this.#element.setAttribute('aria-hidden', 'true');
		this.#element.addEventListener('click', this.#onClick);
		document.body.appendChild(this.#element);

		this.#resizeObserver = new ResizeObserver(() => this.update());
		this.#resizeObserver.observe(document.body);
		window.addEventListener('resize', this.#onResize);
		this.update();
	}

	update(): void {
		if (this.#isDisposed) {
			return;
		}

		this.#element.style.right = `${window.innerWidth - document.documentElement.clientWidth}px`;

		const documentHeight = document.documentElement.scrollHeight;
		const rulerHeight = this.#element.getBoundingClientRect().height;
		if (documentHeight <= 0 || rulerHeight <= 0) {
			this.#element.replaceChildren();
			return;
		}

		const markers: DiffOverviewRulerMarker[] = [];
		for (const element of document.querySelectorAll<HTMLElement>(diffMarkerSelector)) {
			const className = this.#getMarkerClass(element);
			if (!className) {
				continue;
			}

			const bounds = element.getBoundingClientRect();
			markers.push({
				className,
				top: (bounds.top + window.scrollY) / documentHeight * rulerHeight,
				height: Math.max(3, bounds.height / documentHeight * rulerHeight),
			});
		}

		markers.sort((a, b) => a.top - b.top);
		const mergedMarkers = mergeOverlappingMarkers(markers);
		this.#element.replaceChildren(...mergedMarkers.map(marker => {
			const markerElement = document.createElement('div');
			markerElement.className = `diff-overview-ruler-marker ${marker.className}`;
			markerElement.style.top = `${marker.top / rulerHeight * 100}%`;
			markerElement.style.height = `${marker.height}px`;
			return markerElement;
		}));
	}

	dispose(): void {
		if (this.#isDisposed) {
			return;
		}

		this.#isDisposed = true;
		this.#resizeObserver.disconnect();
		this.#element.removeEventListener('click', this.#onClick);
		window.removeEventListener('resize', this.#onResize);
		this.#element.remove();
	}

	readonly #onClick = (event: MouseEvent): void => {
		const bounds = this.#element.getBoundingClientRect();
		const documentHeight = document.documentElement.scrollHeight;
		if (bounds.height <= 0 || documentHeight <= 0) {
			return;
		}

		const clickY = event.clientY - bounds.top;
		window.scrollTo({
			top: (clickY / bounds.height) * documentHeight - window.innerHeight / 2
		});
	};

	readonly #onResize = (): void => this.update();

	#getMarkerClass(element: HTMLElement): string | undefined {
		if (element.classList.contains('code-line-diff-modified')) {
			return 'diff-overview-ruler-marker--modified';
		}
		if (element.classList.contains('code-line-diff-deleted') || element.classList.contains('diff-change-indicator-deletion')) {
			return 'diff-overview-ruler-marker--removed';
		}
		if (element.classList.contains('code-line-diff-added')) {
			return 'diff-overview-ruler-marker--added';
		}
		return undefined;
	}
}

function mergeOverlappingMarkers(markers: readonly DiffOverviewRulerMarker[]): DiffOverviewRulerMarker[] {
	const mergedMarkers: DiffOverviewRulerMarker[] = [];
	for (const marker of markers) {
		const previousMarker = mergedMarkers[mergedMarkers.length - 1];
		if (previousMarker?.className === marker.className && marker.top < previousMarker.top + previousMarker.height) {
			previousMarker.height = Math.max(previousMarker.top + previousMarker.height, marker.top + marker.height) - previousMarker.top;
		} else {
			mergedMarkers.push({ ...marker });
		}
	}
	return mergedMarkers;
}
