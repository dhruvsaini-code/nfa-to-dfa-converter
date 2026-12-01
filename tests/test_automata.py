import unittest
import xml.etree.ElementTree as ET
from app import app, convert_nfa_to_dfa, minimize_dfa, nfa_accepts, build_jflap_xml


class AutomataConverterTestSuite(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_ends_in_01_nfa_to_dfa(self):
        nfa = {
            "states": ["q0", "q1", "q2"],
            "alphabet": ["0", "1"],
            "start_state": "q0",
            "final_states": ["q2"],
            "transitions": {
                "q0": {"0": ["q0", "q1"], "1": ["q0"]},
                "q1": {"1": ["q2"]},
            },
            "epsilon_transitions": {},
        }
        dfa = convert_nfa_to_dfa(nfa)
        self.assertEqual(dfa["start_state"], "{q0}")
        self.assertEqual(dfa["states"], ["{q0}", "{q0,q1}", "{q0,q2}"])
        self.assertEqual(dfa["final_states"], ["{q0,q2}"])

        min_dfa = minimize_dfa(dfa)
        self.assertTrue(min_dfa["already_minimal"])
        self.assertEqual(min_dfa["minimized_count"], 3)

    def test_epsilon_nfa_closure_and_minimization(self):
        # NFA with redundant equivalent states via epsilon transitions
        nfa = {
            "states": ["q0", "q1", "q2"],
            "alphabet": ["a", "b"],
            "start_state": "q0",
            "final_states": ["q2"],
            "transitions": {
                "q0": {"a": ["q0"]},
                "q1": {"b": ["q1"]},
                "q2": {"a": ["q2"]},
            },
            "epsilon_transitions": {
                "q0": ["q1"],
                "q1": ["q2"],
            },
        }
        dfa = convert_nfa_to_dfa(nfa)
        self.assertEqual(dfa["epsilon_closures"]["q0"], "{q0,q1,q2}")
        self.assertEqual(dfa["start_state"], "{q0,q1,q2}")
        self.assertIn("{q0,q1,q2}", dfa["final_states"])

    def test_dfa_minimization_reduces_redundant_states(self):
        # Construct a 4-state DFA where q1 and q2 are indistinguishable
        dfa_input = {
            "states": ["A", "B", "C", "D"],
            "alphabet": ["0", "1"],
            "start_state": "A",
            "final_states": ["D"],
            "transitions": {
                "A": {"0": "B", "1": "C"},
                "B": {"0": "D", "1": "B"},
                "C": {"0": "D", "1": "C"},
                "D": {"0": "D", "1": "D"},
            },
        }
        min_dfa = minimize_dfa(dfa_input)
        self.assertFalse(min_dfa["already_minimal"])
        self.assertEqual(min_dfa["original_count"], 4)
        self.assertEqual(min_dfa["minimized_count"], 3)

    def test_flask_endpoints_and_batch_equivalence(self):
        r_home = self.client.get("/")
        self.assertEqual(r_home.status_code, 200)
        self.assertIn(b"Minimized DFA", r_home.data)
        self.assertIn(b"Batch Equivalence Test", r_home.data)

        nfa = {
            "states": ["q0", "q1", "q2"],
            "alphabet": ["0", "1"],
            "start_state": "q0",
            "final_states": ["q2"],
            "transitions": {
                "q0": {"0": ["q0", "q1"], "1": ["q0"]},
                "q1": {"1": ["q2"]},
            },
            "epsilon_transitions": {},
        }
        r_conv = self.client.post("/convert", json=nfa)
        self.assertEqual(r_conv.status_code, 200)
        res = r_conv.get_json()["result"]
        self.assertIn("minimized_dfa", res)
        self.assertIn("min_dfa_jff", res)

        r_batch = self.client.post(
            "/test-batch",
            json={
                "nfa": nfa,
                "dfa_transitions": res["transitions"],
                "dfa_start_state": res["start_state"],
                "dfa_final_states": res["final_states"],
                "strings": ["", "0", "01", "1101", "010", "111"],
            },
        )
        self.assertEqual(r_batch.status_code, 200)
        batch = r_batch.get_json()
        self.assertTrue(batch["success"])
        self.assertTrue(batch["all_equivalent"])
        verdicts = {item["input"]: item["dfa_accepted"] for item in batch["results"]}
        self.assertFalse(verdicts["ε (empty)"])
        self.assertTrue(verdicts["01"])
        self.assertTrue(verdicts["1101"])
        self.assertFalse(verdicts["010"])

    def test_jflap_xml_is_valid(self):
        nfa = {
            "states": ["q0", "q1"],
            "alphabet": ["0"],
            "start_state": "q0",
            "final_states": ["q1"],
            "transitions": {"q0": {"0": ["q1"]}},
            "epsilon_transitions": {"q1": ["q0"]},
        }
        xml_str = build_jflap_xml(nfa, is_dfa=False)
        root = ET.fromstring(xml_str)
        self.assertEqual(root.find("type").text, "fa")
        states = root.findall("automaton/state")
        self.assertEqual(len(states), 2)


if __name__ == "__main__":
    unittest.main()
