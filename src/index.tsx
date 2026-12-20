// First: it must see every listener that later modules register on the window and the document.
import "./secondWindow/install";
import { startApplication } from "./bootstrap";

void startApplication();
