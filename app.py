from flask import Flask, render_template, request, jsonify
from collections import deque
import os
import uuid
import xml.etree.ElementTree as ET

try:
    from graphviz import Digraph
    HAS_GRAPHVIZ_PKG = True
except ImportError:
    HAS_GRAPHVIZ_PKG = False

app = Flask(__name__)

GRAPH_DIR = os.path.join("static", "graphs")
os.makedirs(GRAPH_DIR, exist_ok=True)


# ============================================================
# NFA ALGORITHM
# ============================================================

def epsilon_closure(states, epsilon_transitions, order_map=None):
    closure = set(states)
    stack = list(states)

    while stack:
        state = stack.pop()
        for next_state in epsilon_transitions.get(state, []):
            if next_state not in closure:
                closure.add(next_state)
                stack.append(next_state)

    if order_map:
        return sorted(closure, key=lambda s: order_map.get(s, 9999))
    return sorted(closure)


def move(states, symbol, transitions, order_map=None):
    result = set()
    for state in states:
        for next_state in transitions.get(state, {}).get(symbol, []):
            result.add(next_state)
    if order_map:
        return sorted(result, key=lambda s: order_map.get(s, 9999))
    return sorted(result)


def set_name(states):
    if not states:
        return "∅"
    return "{" + ",".join(states) + "}"


# ============================================================
# NFA → DFA SUBSET CONSTRUCTION
# ============================================================

def convert_nfa_to_dfa(data):
    nfa_states = data["states"]
    alphabet = data["alphabet"]
    start_state = data["start_state"]
    final_states = set(data["final_states"])
    transitions = data["transitions"]
    epsilon_transitions = data["epsilon_transitions"]

    order_map = {s: idx for idx, s in enumerate(nfa_states)}

    steps = []
    detailed_steps = []

    # --------------------------------------------------------
    # COMPUTE ALL EPSILON CLOSURES FOR DISPLAY
    # --------------------------------------------------------
    epsilon_closures = {}
    closures_list = []
    for s in nfa_states:
        ec = epsilon_closure([s], epsilon_transitions, order_map)
        epsilon_closures[s] = set_name(ec)
        closures_list.append({"q": s, "set": ec})

    steps.append({
        "title": "Compute ε-closures for all NFA states",
        "text": " | ".join(
            f"ε-closure({s}) = {epsilon_closures[s]}"
            for s in nfa_states
        )
    })

    # --------------------------------------------------------
    # INITIAL STATE
    # --------------------------------------------------------
    start_closure = epsilon_closure([start_state], epsilon_transitions, order_map)
    dfa_start = tuple(start_closure)

    steps.append({
        "title": "Initial DFA State",
        "text": f"Start state of DFA is ε-closure({start_state}) = {set_name(start_closure)}"
    })

    # --------------------------------------------------------
    # SUBSET CONSTRUCTION (BFS ORDER)
    # --------------------------------------------------------
    unprocessed = deque([dfa_start])
    dfa_states_ordered = [dfa_start]
    dfa_states_set = {dfa_start}
    dfa_transitions = {}

    while unprocessed:
        current = unprocessed.popleft()
        current_name = set_name(current)

        if current_name not in dfa_transitions:
            dfa_transitions[current_name] = {}

        for symbol in alphabet:
            reachable = move(current, symbol, transitions, order_map)
            closure = epsilon_closure(reachable, epsilon_transitions, order_map)
            next_state = tuple(closure)
            next_name = set_name(next_state)

            is_new = next_state not in dfa_states_set
            dfa_transitions[current_name][symbol] = next_name

            steps.append({
                "title": f"Transition from {current_name} on '{symbol}'",
                "text": (
                    f"move({current_name}, {symbol}) = {set_name(reachable)} → "
                    f"ε-closure({set_name(reachable)}) = {next_name}"
                )
            })

            detailed_steps.append({
                "T": current_name,
                "a": symbol,
                "mv": set_name(reachable),
                "cl": next_name,
                "isNew": is_new
            })

            if is_new:
                dfa_states_set.add(next_state)
                dfa_states_ordered.append(next_state)
                unprocessed.append(next_state)

                steps.append({
                    "title": "New DFA State Discovered",
                    "text": f"Added {next_name} to the queue of unprocessed DFA states."
                })

    # --------------------------------------------------------
    # DFA FINAL STATES & STRUCTURED DSTATES
    # --------------------------------------------------------
    dfa_final_states = []
    dstates_structured = []

    for idx, state in enumerate(dfa_states_ordered):
        s_name = set_name(state)
        is_final = any(final_state in state for final_state in final_states)
        if is_final:
            dfa_final_states.append(s_name)
        dstates_structured.append({
            "key": s_name,
            "set": list(state),
            "final": is_final,
            "start": (idx == 0),
            "dead": (len(state) == 0)
        })

    dfa_state_names = [set_name(state) for state in dfa_states_ordered]

    steps.append({
        "title": "Determine DFA Final States",
        "text": (
            f"Any DFA state containing at least one NFA final state ({set_name(sorted(final_states, key=lambda s: order_map.get(s, 9999)))}) is marked final: "
            + (", ".join(dfa_final_states) if dfa_final_states else "None")
        )
    })

    return {
        "states": dfa_state_names,
        "alphabet": alphabet,
        "start_state": set_name(dfa_start),
        "final_states": dfa_final_states,
        "transitions": dfa_transitions,
        "epsilon_closures": epsilon_closures,
        "closures": closures_list,
        "dstates": dstates_structured,
        "detailed_steps": detailed_steps,
        "steps": steps
    }


# ============================================================
# DFA MINIMIZATION (PARTITION REFINEMENT / MOORE'S ALGORITHM)
# ============================================================

def minimize_dfa(dfa_result):
    """
    Minimize a complete DFA using iterative partition refinement.
    Returns minimized states, transitions, start_state, final_states,
    structured dstates, and step-by-step partition history.
    """
    states = dfa_result["states"]
    alphabet = dfa_result["alphabet"]
    start_state = dfa_result["start_state"]
    final_set = set(dfa_result["final_states"])
    transitions = dfa_result["transitions"]

    accepting = [s for s in states if s in final_set]
    non_accepting = [s for s in states if s not in final_set]

    partitions = []
    if accepting:
        partitions.append(accepting)
    if non_accepting:
        partitions.append(non_accepting)

    def format_partition(parts):
        return ["{" + ", ".join(p) + "}" for p in parts]

    partition_steps = [{
        "iteration": 0,
        "label": "P₀ (Initial split: Accepting vs Non-accepting)",
        "groups": format_partition(partitions)
    }]

    iteration = 0
    while True:
        iteration += 1
        state_to_group = {}
        for idx, group in enumerate(partitions):
            for s in group:
                state_to_group[s] = idx

        new_partitions = []
        for group in partitions:
            buckets = {}
            for s in group:
                sig = tuple(state_to_group.get(transitions[s][a], -1) for a in alphabet)
                buckets.setdefault(sig, []).append(s)
            new_partitions.extend(buckets.values())

        if new_partitions == partitions:
            break

        partitions = new_partitions
        partition_steps.append({
            "iteration": iteration,
            "label": f"P{iteration} (Refined equivalence classes)",
            "groups": format_partition(partitions)
        })

    # Name each minimized state (if a group has 1 state keep its name, else join with " / ")
    # Or use clean M0, M1... or representative group names
    group_names = []
    state_to_min = {}
    for idx, group in enumerate(partitions):
        name = group[0] if len(group) == 1 else "[" + ", ".join(group) + "]"
        group_names.append(name)
        for s in group:
            state_to_min[s] = name

    min_start = state_to_min[start_state]
    min_finals = []
    min_transitions = {}
    min_dstates = []

    for idx, group in enumerate(partitions):
        rep = group[0]
        m_name = group_names[idx]
        is_final = rep in final_set
        is_start = (m_name == min_start)
        is_dead = (len(group) == 1 and rep == "∅")
        if is_final:
            min_finals.append(m_name)
        min_transitions[m_name] = {
            a: state_to_min[transitions[rep][a]]
            for a in alphabet
        }
        min_dstates.append({
            "key": m_name,
            "merged_from": group,
            "final": is_final,
            "start": is_start,
            "dead": is_dead
        })

    return {
        "states": group_names,
        "alphabet": alphabet,
        "start_state": min_start,
        "final_states": min_finals,
        "transitions": min_transitions,
        "dstates": min_dstates,
        "partition_steps": partition_steps,
        "original_count": len(states),
        "minimized_count": len(group_names),
        "already_minimal": len(states) == len(group_names)
    }


def nfa_accepts(nfa_data, tokens):
    """Simulate an NFA (with epsilon transitions) on a token sequence."""
    eps_trans = nfa_data.get("epsilon_transitions", {})
    trans = nfa_data.get("transitions", {})
    finals = set(nfa_data.get("final_states", []))
    alphabet = set(nfa_data.get("alphabet", []))

    for tk in tokens:
        if tk not in alphabet:
            return False, f"Symbol '{tk}' is not in alphabet."

    current = set(epsilon_closure([nfa_data["start_state"]], eps_trans))
    for tk in tokens:
        moved = move(current, tk, trans)
        current = set(epsilon_closure(moved, eps_trans))

    return any(s in finals for s in current), None


# ============================================================
# DOT SOURCE GENERATORS + GRAPHVIZ FALLBACK
# ============================================================

def build_nfa_dot_source(data):
    lines = [
        'digraph NFA {',
        '    rankdir=LR;',
        '    bgcolor="transparent";',
        '    pad="0.5";',
        '    nodesep="0.8";',
        '    ranksep="1.0";',
        '    node [shape=circle, fontname="Figtree, Arial", fontsize=14, fontcolor="#12352f", color="#12352f", penwidth=2, style=filled, fillcolor="#fffdf8"];',
        '    edge [fontname="Figtree, Arial", fontsize=12, fontcolor="#12352f", color="#2b6256", penwidth=1.8, arrowsize=0.8];',
        '    "__start" [shape=none, label="", width=0, height=0, style=""];',
        f'    "__start" -> "{data["start_state"]}" [color="#12352f", penwidth=2];'
    ]

    final_states = set(data["final_states"])
    for state in data["states"]:
        if state in final_states:
            lines.append(
                f'    "{state}" [shape=doublecircle, label="{state}", fontcolor="#12352f", color="#c8a24a", fillcolor="#fffdf8", penwidth=2.4];'
            )
        else:
            lines.append(
                f'    "{state}" [shape=circle, label="{state}", fontcolor="#12352f", color="#12352f", fillcolor="#fffdf8", penwidth=2];'
            )

    grouped_edges = {}
    for from_state, symbols in data["transitions"].items():
        for symbol, destinations in symbols.items():
            for destination in destinations:
                key = (from_state, destination)
                grouped_edges.setdefault(key, []).append(symbol)

    for (from_state, destination), syms in grouped_edges.items():
        label = ", ".join(syms)
        lines.append(
            f'    "{from_state}" -> "{destination}" [label="{label}"];'
        )

    for from_state, destinations in data["epsilon_transitions"].items():
        for destination in destinations:
            lines.append(
                f'    "{from_state}" -> "{destination}" [label="ε", style=dashed];'
            )

    lines.append('}')
    return "\n".join(lines)


def build_dfa_dot_source(result):
    lines = [
        'digraph DFA {',
        '    rankdir=LR;',
        '    bgcolor="transparent";',
        '    pad="0.5";',
        '    nodesep="0.8";',
        '    ranksep="1.0";',
        '    node [fontname="Figtree, Arial", fontsize=13, fontcolor="#12352f", color="#12352f", penwidth=2, style=filled, fillcolor="#fffdf8"];',
        '    edge [fontname="Figtree, Arial", fontsize=11, fontcolor="#12352f", color="#2b6256", penwidth=1.8, arrowsize=0.8];',
        '    "__start" [shape=none, label="", width=0, height=0, style=""];',
        f'    "__start" -> "{result["start_state"]}" [color="#12352f", penwidth=2];'
    ]

    final_set = set(result["final_states"])
    for state in result["states"]:
        if state in final_set:
            lines.append(
                f'    "{state}" [shape=doublecircle, label="{state}", fontcolor="#12352f", color="#c8a24a", fillcolor="#fffdf8", penwidth=2.4];'
            )
        elif state == "∅":
            lines.append(
                f'    "{state}" [shape=circle, label="{state}", fontcolor="#56655f", color="#56655f", fillcolor="#fffdf8", style="filled,dashed", penwidth=1.8];'
            )
        else:
            lines.append(
                f'    "{state}" [shape=circle, label="{state}", fontcolor="#12352f", color="#12352f", fillcolor="#fffdf8", penwidth=2];'
            )

    for from_state, symbols in result["transitions"].items():
        grouped = {}
        for symbol, destination in symbols.items():
            grouped.setdefault(destination, []).append(symbol)

        for destination, syms in grouped.items():
            label = ", ".join(syms)
            lines.append(
                f'    "{from_state}" -> "{destination}" [label="{label}"];'
            )

    lines.append('}')
    return "\n".join(lines)


def create_nfa_graph(data):
    if not HAS_GRAPHVIZ_PKG:
        return None
    try:
        graph = Digraph("NFA", format="svg")
        graph.attr(rankdir="LR", bgcolor="transparent", pad="0.5", nodesep="0.8", ranksep="1")
        graph.attr(
            "node", shape="circle", fontname="Arial", fontsize="14",
            fontcolor="#12352f", color="#12352f", penwidth="2",
            style="filled", fillcolor="#fffdf8"
        )
        graph.attr(
            "edge", fontname="Arial", fontsize="12", fontcolor="#12352f",
            color="#2b6256", penwidth="1.8", arrowsize="0.8"
        )
        graph.node("__start", shape="none", label="")
        graph.edge("__start", data["start_state"], color="#12352f", penwidth="2")

        states = data["states"]
        final_states = set(data["final_states"])

        for state in states:
            if state in final_states:
                graph.node(
                    state, shape="doublecircle", label=state,
                    fontcolor="#12352f", color="#c8a24a", fillcolor="#fffdf8", penwidth="2.4"
                )
            else:
                graph.node(
                    state, shape="circle", label=state,
                    fontcolor="#12352f", color="#12352f", fillcolor="#fffdf8", penwidth="2"
                )

        for from_state, symbols in data["transitions"].items():
            for symbol, destinations in symbols.items():
                for destination in destinations:
                    graph.edge(from_state, destination, label=symbol)

        for from_state, destinations in data["epsilon_transitions"].items():
            for destination in destinations:
                graph.edge(from_state, destination, label="ε", style="dashed")

        filename = f"nfa_{uuid.uuid4().hex}"
        path = graph.render(filename=filename, directory=GRAPH_DIR, cleanup=True)
        return "/" + path.replace("\\", "/")
    except Exception:
        return None


def create_dfa_graph(result):
    if not HAS_GRAPHVIZ_PKG:
        return None
    try:
        graph = Digraph("DFA", format="svg")
        graph.attr(rankdir="LR", bgcolor="transparent", pad="0.5", nodesep="0.8", ranksep="1")
        graph.attr(
            "node", fontname="Arial", fontsize="13", fontcolor="#12352f",
            color="#12352f", penwidth="2", style="filled", fillcolor="#fffdf8"
        )
        graph.attr(
            "edge", fontname="Arial", fontsize="11", fontcolor="#12352f",
            color="#2b6256", penwidth="1.8", arrowsize="0.8"
        )
        graph.node("__start", shape="none", label="")

        for state in result["states"]:
            if state in result["final_states"]:
                graph.node(
                    state, shape="doublecircle", label=state,
                    fontcolor="#12352f", color="#c8a24a", fillcolor="#fffdf8", penwidth="2.4"
                )
            else:
                graph.node(
                    state, shape="circle", label=state,
                    fontcolor="#12352f", color="#12352f", fillcolor="#fffdf8", penwidth="2"
                )

        graph.edge("__start", result["start_state"], color="#12352f", penwidth="2")

        for from_state, symbols in result["transitions"].items():
            grouped = {}
            for symbol, destination in symbols.items():
                grouped.setdefault(destination, []).append(symbol)
            for destination, syms in grouped.items():
                graph.edge(from_state, destination, label=", ".join(syms))

        filename = f"dfa_{uuid.uuid4().hex}"
        path = graph.render(filename=filename, directory=GRAPH_DIR, cleanup=True)
        return "/" + path.replace("\\", "/")
    except Exception:
        return None


# ============================================================
# JFLAP (.jff) EXPORT GENERATOR
# ============================================================

def build_jflap_xml(automaton, is_dfa=True):
    structure = ET.Element("structure")
    type_el = ET.SubElement(structure, "type")
    type_el.text = "fa"
    fa = ET.SubElement(structure, "automaton")

    states = automaton["states"]
    start_state = automaton["start_state"]
    final_states = set(automaton["final_states"])

    state_id_map = {}
    import math
    count = max(len(states), 1)
    radius = max(140, 45 * count)
    cx, cy = 320, 240

    for idx, s in enumerate(states):
        state_id_map[s] = str(idx)
        angle = (2 * math.pi * idx) / count
        x = round(cx + radius * math.cos(angle), 1)
        y = round(cy + radius * math.sin(angle), 1)

        st_el = ET.SubElement(fa, "state", id=str(idx), name=s)
        ET.SubElement(st_el, "x").text = str(x)
        ET.SubElement(st_el, "y").text = str(y)
        if s == start_state:
            ET.SubElement(st_el, "initial")
        if s in final_states:
            ET.SubElement(st_el, "final")

    if is_dfa:
        for from_s, sym_map in automaton["transitions"].items():
            for sym, to_s in sym_map.items():
                tr_el = ET.SubElement(fa, "transition")
                ET.SubElement(tr_el, "from").text = state_id_map[from_s]
                ET.SubElement(tr_el, "to").text = state_id_map[to_s]
                ET.SubElement(tr_el, "read").text = sym
    else:
        for from_s, sym_map in automaton.get("transitions", {}).items():
            for sym, dests in sym_map.items():
                for to_s in dests:
                    if from_s in state_id_map and to_s in state_id_map:
                        tr_el = ET.SubElement(fa, "transition")
                        ET.SubElement(tr_el, "from").text = state_id_map[from_s]
                        ET.SubElement(tr_el, "to").text = state_id_map[to_s]
                        ET.SubElement(tr_el, "read").text = sym
        for from_s, dests in automaton.get("epsilon_transitions", {}).items():
            for to_s in dests:
                if from_s in state_id_map and to_s in state_id_map:
                    tr_el = ET.SubElement(fa, "transition")
                    ET.SubElement(tr_el, "from").text = state_id_map[from_s]
                    ET.SubElement(tr_el, "to").text = state_id_map[to_s]
                    ET.SubElement(tr_el, "read")

    xml_bytes = ET.tostring(structure, encoding="utf-8", xml_declaration=True)
    return xml_bytes.decode("utf-8")


# ============================================================
# ROUTES
# ============================================================

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/convert", methods=["POST"])
def convert():
    try:
        data = request.get_json()
        result = convert_nfa_to_dfa(data)
        minimized = minimize_dfa(result)

        result["nfa_graph"] = create_nfa_graph(data)
        result["dfa_graph"] = create_dfa_graph(result)
        result["nfa_dot"] = build_nfa_dot_source(data)
        result["dfa_dot"] = build_dfa_dot_source(result)
        result["dfa_jff"] = build_jflap_xml(result, is_dfa=True)
        result["nfa_jff"] = build_jflap_xml(data, is_dfa=False)
        result["minimized_dfa"] = minimized
        result["min_dfa_jff"] = build_jflap_xml(minimized, is_dfa=True)

        return jsonify({
            "success": True,
            "result": result
        })

    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400


@app.route("/test-batch", methods=["POST"])
def test_batch():
    """Run a list of test strings on both the original NFA and the converted DFA to verify equivalence."""
    try:
        data = request.get_json()
        nfa_data = data["nfa"]
        dfa_transitions = data["dfa_transitions"]
        dfa_start = data["dfa_start_state"]
        dfa_finals = set(data["dfa_final_states"])
        alphabet = nfa_data.get("alphabet", [])
        test_strings = data.get("strings", [])

        single_char = all(len(a) == 1 for a in alphabet)
        results = []

        for raw in test_strings:
            s = str(raw).strip()
            if s in ("ε", "epsilon", '""', "''"):
                s = ""
            tokens = list(s) if single_char else [t for t in s.replace(",", " ").split() if t]

            nfa_ok, nfa_err = nfa_accepts(nfa_data, tokens)

            cur = dfa_start
            dfa_err = None
            path = [cur]
            for tk in tokens:
                if cur not in dfa_transitions or tk not in dfa_transitions[cur]:
                    dfa_err = f"Symbol '{tk}' is not in alphabet."
                    break
                cur = dfa_transitions[cur][tk]
                path.append(cur)

            dfa_ok = (cur in dfa_finals) if dfa_err is None else False
            err = nfa_err or dfa_err

            results.append({
                "input": s if s != "" else "ε (empty)",
                "nfa_accepted": nfa_ok if err is None else None,
                "dfa_accepted": dfa_ok if err is None else None,
                "equivalent": (nfa_ok == dfa_ok) if err is None else False,
                "path": path,
                "error": err
            })

        return jsonify({
            "success": True,
            "results": results,
            "all_equivalent": all(r["equivalent"] for r in results)
        })
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400


@app.route("/test-string", methods=["POST"])
def test_string():
    try:
        data = request.get_json()
        transitions = data["transitions"]
        current = data["start_state"]
        final_states = set(data["final_states"])
        test = data["test"]

        path = [current]
        symbols = []
        trace = []

        tokens = test if isinstance(test, list) else list(str(test).strip())

        for symbol in tokens:
            if current not in transitions:
                return jsonify({
                    "accepted": False,
                    "path": path,
                    "symbols": symbols,
                    "trace": trace,
                    "error": f"State {current} has no outgoing transitions."
                })

            if symbol not in transitions[current]:
                return jsonify({
                    "accepted": False,
                    "path": path,
                    "symbols": symbols,
                    "trace": trace,
                    "error": f"“{symbol}” is not in the DFA alphabet."
                })

            next_st = transitions[current][symbol]
            symbols.append(symbol)
            trace.append({
                "from": current,
                "symbol": symbol,
                "to": next_st
            })
            current = next_st
            path.append(current)

        accepted = current in final_states

        return jsonify({
            "accepted": accepted,
            "path": path,
            "symbols": symbols,
            "trace": trace,
            "message": (
                f"String accepted — halted in final state {current}."
                if accepted
                else f"String rejected — halted in non-final state {current}."
            )
        })

    except Exception as e:
        return jsonify({
            "accepted": False,
            "error": str(e)
        }), 400


if __name__ == "__main__":
    app.run(debug=True, port=5001)
