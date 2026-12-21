---
title: "Management modal"
kind: "component"
isDraft: true
component:
  implementation: "src/vs/workbench/browser/managementModal/managementModal.ts"
  relatedSources:
    - "src/vs/workbench/browser/managementModal/managementModalTable.ts"
  api:
    - "IManagementModalOptions.navigation"
    - "IManagementModalOptions.filterBar"
    - "IManagementModalOptions.actions"
    - "IManagementModalOptions.table"
    - "IManagementModalOptions.details"
    - "IManagementModalOptions.renderPage"
    - "IManagementModalColumn.sort"
    - "IManagementModalRowAction.run"
    - "ManagementModalWidget.selectNavigation"
    - "ManagementModalWidget.setRows"
    - "ManagementModalWidget.setNotices"
    - "ManagementModalWidget.setCollectionMessage"
    - "ManagementModalWidget.openDetails"
    - "ManagementModalWidget.openForm"
    - "ManagementModalWidget.closeForm"
    - "ManagementModalWidget.getViewState"
    - "ManagementModalWidget.onDidChangeNavigation"
    - "ManagementModalWidget.onDidChangeFilter"
    - "getManagementModalAccessibilityHelp"
  fixtures:
    - "managementModal/Default"
    - "managementModal/DetailsOpen"
    - "managementModal/Empty"
---

# ManagementModalWidget

## Overview

The content of a [management modal](../../../../../.github/skills/design-system/patterns/modal.design.md) for a table-led collection: navigation, a filter bar, a page header, a sortable table or a custom page, and details beside the table.

## Usage

- Use it when the collection reads best as a table. Lists with collapsible groups, cards, or details that replace the list aren't supported yet.
- Host it in a modal editor that asks for a compact header; the host owns the task title and Close.
- The consumer owns the data. It filters the rows, renders cells, details and pages, and supplies the menus. The widget owns layout, sorting, selection, the detail panel, the draft form, Escape order and view state.
- Use collection destinations for scopes of one collection, and page destinations for different content, such as history or templates. With a single destination the navigation is left out and the collection takes its space.
- Give each sortable column a comparator that takes the direction, so its tie-breaks stay stable both ways. Leave `sort` out of a column that shouldn't sort.
- Treat row actions as shortcuts: the row's context menu offers the same actions, for keyboard and screen reader users.
- Call `selectNavigation` once the consumer is ready, or `restoreViewState` to reopen where it was.
- Show loading and failures that leave the rows usable as notices. Use a collection message when there are no rows to show.
- Give a form that holds a draft `canClose`, so Escape, Close and choosing a destination ask before discarding it. Call `closeForm` before opening another form over it.
- Two differences from the pattern while this is a draft: the details open over the end of the table instead of beside a narrower one, and narrow widths stack the navigation, table and details instead of drilling in with Back. Controls the details cover entirely leave the tab order until the details close; in a group they cover only in part, such as the state filter or the page actions, the rest stay in reach.

## Accessibility

- Name the navigation, the filter bar, the table, its column headers and the details. Each row needs an accessible label; the labels also feed the Accessible View.
- Tab reaches the navigation, filters, search, page actions, column headers and table. Left, Right, Home and End move between column headers, Enter or Space sorts, and Down Arrow enters the table.
- Enter opens a row's details and Shift+F10 its context menu. Escape closes the draft form, then the details, then the modal, and focus returns to the row, then to the opener.
- The widget announces destination and sort changes. Keep the collection status current, so filter changes are heard too.
- Build the accessibility help from `getManagementModalAccessibilityHelp` and add lines about the consumer's own content.

## Preview

A list of skills with sortable columns, a state filter, a notice and details beside the table.
