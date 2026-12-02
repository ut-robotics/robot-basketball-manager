import {classMap, html, LitElement} from "../lib/lit.mjs";
import ServerWebsocketApi from "../js/server-websocket-api.js";
import '../components/game-info-box-counter/game-info-box-counter.js';

class TeamView extends LitElement {
    static get properties() {
        return {
            gameInfo: {type: Object},
            isEnabled: {type: Boolean},
        };
    }

    constructor() {
        super();
        const urlParams = new URLSearchParams(document.location.search);
        this.sideIndex = parseInt(urlParams.get('side'), 10);
        this.basket = urlParams.get('basket');

        this.serverWebsocketApi = new ServerWebsocketApi(this.gameID);
        this.serverWebsocketApi.onMessage(this.onSocketMessage.bind(this));

        this.serverTimeOffset = 0;

        this.isEnabled = true;
    }

    createRenderRoot() {
        return this;
    }

    getLastRound() {
        const rounds = this.gameInfo.rounds;
        return rounds[rounds.length - 1];
    }

    getRobotIndex() {
        if (this.sideIndex === 0 || this.sideIndex === 1) {
            return this.sideIndex;
        }

        const rounds = this.gameInfo.rounds;
        const lastRound = rounds[rounds.length - 1];

        if (!lastRound) {
            return -1;
        }

        if (this.basket === 'blue' || this.basket === 'magenta') {
            return lastRound.baskets[0] === this.basket ? 0 : 1;
        }

        return -1;
    }

    getBasketColor() {
        const lastRound = this.getLastRound();

        if (!lastRound) {
            return false;
        }

        const robotIndex = this.getRobotIndex();

        return lastRound.baskets[robotIndex];
    }

    isReady() {
        const lastRound = this.getLastRound();

        if (!lastRound) {
            return false;
        }

        const robotIndex = this.getRobotIndex();

        return lastRound.readyStates[robotIndex];
    }

    handleReadyChanged(event) {
        const isReady = event.target.checked;

        if (this.gameInfo.freeThrows) {
            return;
        }

        // Prevent consecutive presses
        this.isEnabled = false;
        setTimeout(() => this.isEnabled = true, 3000);

        this.serverWebsocketApi.setReady(this.getRobotIndex(), isReady);
    }

    onSocketMessage(message) {
        const nowTime = Date.now();

        try {
            const info = JSON.parse(message);

            switch (info.event) {
                case 'game_state':
                    this.gameInfo = info.params;
                    this.serverTimeOffset = nowTime - info.serverTime;

                    break;
            }
        } catch (error) {
            console.info(error);
        }
    }

    render() {
        if (!this.gameInfo) {
            return html`<div>Game not active</div>`;
        }

        const basketColor = this.getBasketColor();

        const nameClassMap = classMap({
            'robot-name': true,
            [basketColor]: true,
        });

        return html`<div class="container">
            <div class=${nameClassMap}>${this.gameInfo.robots[this.getRobotIndex()].name}</div>
            ${this.renderReady()}
            </div>`;
    }

    renderReady() {
        const isReady = this.isReady();

        const readyContainerClassMap = classMap({
            'ready-container': true,
            ready: isReady,
            enabled: this.isEnabled,
        });

        return html`<div class=${readyContainerClassMap}>
            <label><input type="checkbox" .checked=${isReady} ?disabled=${!this.isEnabled} @change=${this.handleReadyChanged}> Ready</label>
            <div class="timer-container">${this.renderChangeSidesCountdown()}</div>            
            </div>`;
    }

    renderChangeSidesCountdown() {
        const rounds = this.gameInfo.rounds;

        if (!rounds || rounds.length < 2) {
            return null;
        }

        const previousRound = rounds[rounds.length - 2];
        const lastRound = rounds[rounds.length - 1];

        if (!previousRound.isConfirmed || !previousRound.confirmTime || lastRound.runs.length > 0) {
            return null;
        }

        const endTime = previousRound.confirmTime + this.serverTimeOffset + 120 * 1000; // 2 minutes to change sides
        const nowTime = Date.now() + this.serverTimeOffset;

        if (endTime <= nowTime) {
            return null;
        }

        const elapsed = 0;
        const lastStartTime = nowTime;
        const timeLimit = endTime - nowTime;

        return html`<game-info-box-counter 
                ?running=${true} 
                .elapsed=${elapsed}
                .laststarttime=${lastStartTime}
                .timelimit=${timeLimit}
                ?showminutes=${true}
        ></game-info-box-counter>`;
    }
}

customElements.define('team-view', TeamView);