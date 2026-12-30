import { useContext, useId, useState } from 'react';
import { LiteralFields } from './LiteralFields.tsx';
import { ListEntries } from './ListEntries.tsx';
import type { AttrDef } from './cloudlab-core/catalog/index.ts';
import { fieldIssue } from './formDefinition.ts';
import { CircleHelp, CornerDownRight, ExternalLink, Link2, TriangleAlert, Variable, X, Code2, Unlink } from 'lucide-react';
import type { FieldImpact } from './fieldImpact.ts';
import { resourceRefBindingIssue, variableBindingIssue, variablePreview, type ListEntry, type ResourceRefBinding, type ResourceRefCandidate, type ResourceRefEntry, type VariableBinding } from './fieldBindings.ts';
import { isSensitiveExpression, isSensitiveProperty, type VariableDefinition } from './variables.ts';
import { VariablePicker } from './VariablePicker.tsx';
import { ResourceReferencePicker } from './ResourceReferencePicker.tsx';
import { ContextPopover } from './ContextPopover.tsx';
import { ConfiguredValue, type ConfiguredValueProps } from './ConfiguredValue.tsx';
import { fieldLabel } from './fieldLabel.ts';
import { resourceAddress, type InheritedReference } from './resourceHierarchy.ts';
import { resourceDefinition } from './fixture.ts';
import type { Architecture, Resource } from './model.ts';
import { fieldHelpLinks } from './fieldHelp.ts';
import { FieldIssueMarker } from './FieldIssueMarker.tsx';
import { InputContext } from './StudioInputs.tsx';

export type FieldInheritance = { reference?: InheritedReference; available?: InheritedReference; onInherit: (enabled:boolean)=>void; onReveal?: (id:string)=>void };
export type FieldList = { binding?: ResourceRefBinding; candidates: ResourceRefCandidate[]; issue?: string; onChange: (items: ListEntry[] | null) => void };
export type FieldResourceReference = {
	binding?: ResourceRefBinding;
	candidates: ResourceRefCandidate[];
	architecture?: Architecture;
	resource?: Resource;
	onSelect: (refs?: ResourceRefEntry[]) => void;
	onReveal?: (id: string) => void;
};
/** Literal, input, typed resource reference and inherited modes share the same field in both resource editors. */
export function SchemaField({ name, value, definition, onChange, onUnset, variables = [], binding, onBind, onManageVariables, onCreateSensitiveVariable, inheritance, resourceReference, list, path, impact, terraform, hint, compactHint }: {
	name:string; value:string; definition?:AttrDef; onChange:(value:string)=>void; variables?:VariableDefinition[]; binding?:VariableBinding;
	onBind?:(variableId?:string,path?:string[])=>void; onManageVariables?:()=>void; onCreateSensitiveVariable?:(name:string)=>void; inheritance?:FieldInheritance; resourceReference?:FieldResourceReference; path?:string; impact?:FieldImpact;
	terraform?: { expression: string; onConfigure?: () => void; onUnlink?: () => void } & Omit<ConfiguredValueProps, 'expression'>;
	onUnset?: () => void; list?: FieldList; hint?: { text: string; suggestion?: string; onUse?: (value: string) => void };
	/** Non-essential fields hide the always-on description (it stays in the help popover); risk guidance always shows inline. */
	compactHint?: boolean;
}) {
	const id = useId(); const reference = inheritance?.reference;
	const shape = definition?.literalShape;
	const scalarList = !!list && definition?.type === 'list' && (!shape || (shape.kind === 'list' || shape.kind === 'set') && (shape.element?.kind === 'string' || shape.element?.kind === 'number'));
	// A list field that already holds references (several NICs on a VM) opens in the entry editor too, so values and variables can join them.
	const listRefs = scalarList && !list?.binding?.items?.length && list?.binding?.refs.length ? list.binding.refs.map(entry => ({ kind: 'ref' as const, resourceId: entry.resourceId, attribute: entry.attribute })) : undefined;
	const mixed = list?.binding?.items?.length ? list.binding.items : listRefs;
	const refBinding = !mixed && resourceReference?.binding?.refs.length ? resourceReference.binding : undefined;
	const literalEntries = (() => { if (!scalarList) { return undefined; } if (!value.trim()) { return []; } try { const parsed = JSON.parse(value); return Array.isArray(parsed) && parsed.every(item => typeof item === 'string' || typeof item === 'number') ? parsed.map(item => ({ kind: 'value' as const, value: String(item) })) : undefined; } catch { return undefined; } })();
	const entries = mixed ?? literalEntries;
	const sensitive = isSensitiveProperty(definition?.name ?? name, definition?.sensitive) || isSensitiveProperty(name, definition?.sensitive);
	const [sensitiveDraft, setSensitiveDraft] = useState<string | null>(null);
	const suggestedVarName = (path ?? definition?.name ?? name).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^[^a-z_]+/, '') || 'secret';
	const sensitiveDisplay = sensitiveDraft ?? (isSensitiveExpression(value) ? value : '');
	const links = fieldHelpLinks(definition);
	const sensitiveError = sensitive && sensitiveDraft !== null && sensitiveDraft.trim() !== '' && !isSensitiveExpression(sensitiveDraft)
		? 'Use a Terraform reference (var.<name>, data.*, local.*, or azurerm_key_vault_secret.*). Plaintext secrets are not stored.'
		: undefined;
	const canReference = !!resourceReference && !!definition?.refTypes?.length && !sensitive && (!definition.refInferred || resourceReference.candidates.length > 0 || !!resourceReference.binding?.refs.length);
	// Heading picker writes refs only; for mixed lists preserve value/variable entries via the list editor's onChange.
	const headingRefSelect = (refs?: ResourceRefEntry[]) => {
		if (list && definition?.type === 'list' && list.binding?.items?.length) {
			const kept = list.binding.items.filter(entry => entry.kind !== 'ref');
			list.onChange([...kept, ...(refs ?? []).map(entry => ({ kind: 'ref' as const, resourceId: entry.resourceId, attribute: entry.attribute }))]);
			return;
		}
		resourceReference?.onSelect(refs);
	};
	const issue = terraform ? undefined : reference
		? undefined
		: mixed ? list?.issue
		: refBinding
			? resourceRefBindingIssue(refBinding, resourceReference?.architecture, resourceReference!.resource!, definition)
			: binding
				? variableBindingIssue(binding,variables,definition)
				: sensitiveError ?? fieldIssue(value,definition);
	const variable = variables.find(item=>item.id===binding?.variableId);
	const inputs = useContext(InputContext);
	const assigned = !!variable && (!!inputs?.inventory.stored?.includes(variable.name) || !!inputs?.inventory.projectBindings?.includes(variable.name) || !!inputs?.inventory.files?.some(file => !!file.autoLoaded && file.names.includes(variable.name)));
	const isToggle = definition?.type==='bool' && !definition.options?.length && (!value || value==='true' || value==='false');
	const fixed = () => { inheritance?.onInherit(false); onBind?.(undefined); if (!mixed) { resourceReference?.onSelect(undefined); } };
	const props = {id,value,'aria-invalid':!!issue,'aria-required':!!definition?.required,'aria-describedby':id+'-help',onChange:(event:React.ChangeEvent<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>)=>onChange(event.target.value)};
	const hintNode = hint && <p className="field-help address-hint">{hint.text}{hint.suggestion && hint.onUse && <> <button type="button" className="quiet-button" onClick={() => hint.onUse?.(hint.suggestion!)}>Use {hint.suggestion}</button></>}</p>;
	return <div className="schema-field" data-field-path={path??name}>
		<div className="schema-field-heading">
			<div className="field-label-help">
			<label id={id+'-label'} htmlFor={binding||reference||refBinding||isToggle?undefined:id} title={name}>{fieldLabel(name)}{definition?.required&&<span className="field-required" aria-hidden="true"> *</span>}</label><FieldIssueMarker path={path??name}/>
			{definition?.writeOnly && <span className="field-meta-badge field-meta-writeonly" title="Write-only (ephemeral): sent on apply and not stored in Terraform state.">write-only</span>}
			{definition?.deprecated && <span className="field-meta-badge field-meta-deprecated" title="Marked deprecated by the provider schema.">deprecated</span>}
			{definition?.optionalComputed && <span className="field-meta-badge field-meta-default" title="Optional with a provider-assigned default when omitted.">provider default</span>}
			{definition?.description && <ContextPopover compact label={'Help for '+fieldLabel(name)} icon={<CircleHelp size={13}/>} description="Field type and guidance from the current resource definition."><p className="field-help">{definition.description}</p><p className="field-help"><code>{name}</code> · {definition.required?'Required':'Optional'} · {definition.type}{definition.refTypes?.length?' · May reference '+definition.refTypes.join(', '):''}</p>{definition.cidr&&<p className="field-help">Use a CIDR range, such as 10.20.1.0/24. A subnet range must fit inside its parent network.</p>}{definition.riskGuidance&&<p className="field-help field-help-risk"><TriangleAlert size={13} aria-hidden="true"/>{definition.riskGuidance}</p>}{(() => { const links = fieldHelpLinks(definition); return <>{links.docs&&<p className="field-help"><a href={links.docs} target="_blank" rel="noopener noreferrer">Provider documentation</a></p>}{links.tutorial&&<p className="field-help"><a href={links.tutorial} target="_blank" rel="noopener noreferrer">Tutorial</a></p>}</>; })()}</ContextPopover>}{links.docs && <a href={links.docs} target="_blank" rel="noopener noreferrer" aria-label={'Provider documentation for ' + fieldLabel(name)} title="Provider documentation"><ExternalLink size={13}/></a>}
			</div>
			{onBind && !terraform ? <div className="field-value-mode" role="group" aria-label={name+' value mode'}>
				<button aria-pressed={!binding&&!reference&&!refBinding&&!mixed} onClick={fixed}>Value</button>
				{canReference && <ResourceReferencePicker name={name} definition={definition} candidates={resourceReference.candidates} selected={resourceReference.binding?.refs ?? []} onSelect={headingRefSelect} />}
				<VariablePicker onManageVariables={onManageVariables} sensitiveField={isSensitiveProperty(name,definition?.sensitive)} name={name} variables={variables} selectedId={binding?.variableId} selectedPath={binding?.path} definition={definition} onSelect={onBind}/>
			</div>:<span className="schema-field-type">{definition?.type??'value'}</span>}
		</div>
		{terraform ? <div className="terraform-configured" id={id} role="group" aria-labelledby={id+'-label'}><div className="terraform-configured-head"><strong>Calculated by Terraform</strong><code className="terraform-configured-expr" title={terraform.expression}>{terraform.expression}</code></div><ConfiguredValue {...terraform} isName={definition?.name === 'name'}/><div className="terraform-configured-actions">{terraform.onConfigure && <button type="button" className="code-action" onClick={terraform.onConfigure}><Code2 size={14} aria-hidden="true"/>Edit in Terraform</button>}{terraform.onUnlink && <UnlinkTerraform expression={terraform.expression} onUnlink={terraform.onUnlink}/>}</div></div> : reference ? <div className="inherited-field" id={id} role="group" aria-labelledby={id+'-label'}>
			<span className="inheritance-label"><CornerDownRight size={13}/>Inherited from container</span>
			<button className="inheritance-source" onClick={()=>inheritance?.onReveal?.(reference.source.id)} title={reference.expression}><img src={'./assets/'+resourceDefinition(reference.source).icon} alt=""/><strong>{reference.source.label||reference.source.name}</strong><span>{reference.attribute}</span></button>
			<code>{reference.expression}</code><button className="inheritance-override" onClick={fixed}>Use own value</button>
		</div> : refBinding ? <div className="resource-ref-field" id={id} role="group" aria-labelledby={id+'-label'} aria-describedby={id+'-help'}>
			<span className="inheritance-label"><Link2 size={13}/>Typed resource reference</span>
			<div className="resource-ref-chips">{refBinding.refs.map(entry => {
				const target = resourceReference?.architecture?.resources.find(item => item.id === entry.resourceId);
				const expr = target ? resourceAddress(target) + '.' + entry.attribute : 'Missing resource';
				return <div key={entry.resourceId + ':' + entry.attribute} className="resource-ref-chip">
					{target ? <button className="inheritance-source" onClick={() => resourceReference?.onReveal?.(target.id)} title={expr}><img src={'./assets/' + resourceDefinition(target).icon} alt="" /><strong>{target.label || target.name}</strong><span>.{entry.attribute}</span></button> : <span className="resource-ref-missing">Missing resource (.{entry.attribute})</span>}
					<button className="resource-ref-remove" aria-label={'Remove reference ' + expr} onClick={() => { const next = refBinding.refs.filter(item => !(item.resourceId === entry.resourceId && item.attribute === entry.attribute)); resourceReference?.onSelect(next.length ? next : undefined); }}><X size={12} /></button>
				</div>;
			})}</div>
			<code>{definition?.type === 'list' ? '[' + refBinding.refs.map(entry => { const target = resourceReference?.architecture?.resources.find(item => item.id === entry.resourceId); return target ? resourceAddress(target) + '.' + entry.attribute : 'null'; }).join(', ') + ']' : (() => { const target = resourceReference?.architecture?.resources.find(item => item.id === refBinding.refs[0].resourceId); return target ? resourceAddress(target) + '.' + refBinding.refs[0].attribute : 'null'; })()}</code>
			<button className="inheritance-override" onClick={fixed}>Use own value</button>
		</div> : binding ? <div className="field-variable-value" id={id} role="group" aria-labelledby={id+'-label'} aria-describedby={id+'-help'}><span className="variable-chip"><Variable size={14}/><span>{variable?(binding?.path?.length?[variable.name,...binding.path].join(' › '):variable.name):'Missing variable'}</span><button aria-label={'Use fixed value for '+name} onClick={()=>onBind?.(undefined)}><X size={12}/></button></span><small>{variable?variablePreview(variable,isSensitiveProperty(name,definition?.sensitive),binding?.path,assigned):'Choose a valid input'}</small></div>
		: isToggle ? <div className="bool-toggle" id={id} role="radiogroup" aria-labelledby={id+'-label'} aria-describedby={id+'-help'}>{([['','Not set'],['true','On'],['false','Off']] as const).map(([option,text])=><button key={text} type="button" role="radio" aria-checked={value===option} title={option?name+' = '+option:'Leave '+name+' unset (provider default)'} onClick={()=>onChange(option)}>{text}</button>)}</div>
		: definition?.type==='bool'||definition?.options?.length ? <select {...props}><option value="">Not set</option>{(definition.options??['true','false']).map(option=><option key={option}>{option}</option>)}{value&&!(definition.options??['true','false']).includes(value)&&<option>{value}</option>}</select>
		: entries && list ? <ListEntries id={id} labelId={id+'-label'} name={name} entries={entries} element={{type: shape?.element?.kind === 'number' ? 'number' : 'string'}} variables={variables} candidates={list.candidates} onChange={items => list.onChange(items)} onUnset={onUnset ?? (() => list.onChange([]))}/>
		: definition?.literalShape && ['object','list','set','map','tuple'].includes(definition.literalShape.kind) ? <LiteralFields value={value} shape={definition.literalShape} name={name} id={id} labelId={id+'-label'} onChange={onChange} onUnset={onUnset}/>
		: definition?.type==='list'||definition?.type==='map'||definition?.type==='json' ? <textarea {...props} rows={2} spellCheck={false}/>
		: sensitive ? <div className="sensitive-ref-input"><input id={id} type="text" value={sensitiveDisplay} aria-invalid={!!issue} aria-required={!!definition?.required} aria-describedby={id+'-help'} placeholder={'var.'+suggestedVarName} spellCheck={false} onChange={event=>{const next=event.target.value;const trimmed=next.trim();if(!trimmed){setSensitiveDraft(null);onChange('');}else if(isSensitiveExpression(trimmed)){setSensitiveDraft(null);onChange(trimmed);}else{setSensitiveDraft(next);}}}/><button type="button" className="quiet-button" onClick={()=>{setSensitiveDraft(null);if(onCreateSensitiveVariable){onCreateSensitiveVariable(suggestedVarName);}else{onChange('var.'+suggestedVarName);}}} title={onCreateSensitiveVariable?'Creates the sensitive input variable '+suggestedVarName+' and uses it here. The typed text is not kept.':undefined}>{variables.some(variable=>variable.name===suggestedVarName)?'Use':'Create'} sensitive variable (<code>var.{suggestedVarName}</code>)</button></div>
		: <input {...props} type="text" inputMode={definition?.type==='number'?'decimal':undefined} placeholder={definition?.placeholder}/>}
		{!reference&&inheritance?.available&&<button className="restore-inheritance" onClick={()=>inheritance.onInherit(true)}>Use inherited {inheritance.available.source.name}.{inheritance.available.attribute}</button>}
		<div id={id+'-help'} className={issue?'schema-field-error':'field-help'}>{issue ?? (definition?.riskGuidance || compactHint ? '' : definition?.description)}</div>
		{definition?.riskGuidance && !reference && !terraform && <p className="field-help field-help-risk"><TriangleAlert size={13} aria-hidden="true"/> {definition.riskGuidance}</p>}
		{impact && <div className="field-impact" role="note"><TriangleAlert size={15}/><div><strong>{impact.kind === 'replacement' ? 'May replace an existing resource' : 'May stop the instance to update'}</strong><p>{impact.kind === 'replacement' ? 'Changing this argument can require a new resource. Review the plan for affected dependencies.' : 'Review allow_stopping_for_update and the instance status before changing this argument.'}</p>{impact.docsUrl ? <a href={impact.docsUrl} target="_blank" rel="noreferrer">{impact.source}</a> : <small>{impact.source}</small>}</div></div>}
		{hintNode}
	</div>;
}

/** Hands a field back to the form: removes its Terraform expression from the draft only. */
function UnlinkTerraform({ expression, onUnlink }: { expression: string; onUnlink: () => void }) {
	const [asking, setAsking] = useState(false);
	if (!asking) { return <button type="button" className="code-action terraform-unlink" onClick={() => setAsking(true)}><Unlink size={14} aria-hidden="true"/>Set value in form instead</button>; }
	return <div className="terraform-unlink-confirm" role="alertdialog" aria-label="Set value in form instead">
		<p className="field-help">This removes <code>{expression}</code> from the field so you can set a value, variable or resource reference here. Live sync writes the change when the field is valid.</p>
		<div className="terraform-unlink-actions"><button type="button" className="code-action" onClick={() => { setAsking(false); onUnlink(); }}>Remove expression</button><button type="button" className="code-action" onClick={() => setAsking(false)}>Cancel</button></div>
	</div>;
}
