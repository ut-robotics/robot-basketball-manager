import EventEmitter from "events";
import Competition, {CompetitionEventName} from "./competition.mjs";
import {loadCompetition, log, logError, saveCompetition, saveCompetitionSummary, saveGame} from "./util.mjs";
import RobotsApi, {RobotsApiEventName} from "./robots-api.mjs";
import WebSocket, {WebSocketServer} from "ws";
import {Basket} from "./constants.mjs";

export const CompetitionManagerEventName = {
    competitionSaved: 'competitionSaved',
    competitionSummarySaved: 'competitionSummarySaved',
    competitionChanged: 'competitionChanged',
    gameChanged: 'gameChanged',
    competitionCreated: 'competitionCreated',
    gameSetActive: 'gameSetActive',
    activeGameCleared: 'activeGameCleared',
    breakChanged: 'breakChanged',
};

export default class CompetitionManager extends EventEmitter {
    /** @type {?Competition} */
    #competition = null;
    /** @type {string} */
    #competitionDirectory;

    #server;
    /** @type {RobotsApi} */
    #robotsApi;
    /** @type {number} */
    #manualCommandPort;
    /** @type {number} */
    #robotsPort;
    /** @type {number} */
    #basketsPort;
    /** @type {number} */
    #refereePort;
    /** @type {WebSocketServer} */
    #wss;
    /** @type {WebSocketServer} */
    #wssManualCommand;
    /** @type {WebSocketServer} */
    #wssBaskets;
    /** @type {WebSocketServer} */
    #wssReferee;

    get competition() {
        return this.#competition;
    }

    constructor(competitionDirectory, uiServer, manualCommandPort, robotsPort, basketsPort, refereePort) {
        super();
        this.#competitionDirectory = competitionDirectory;
        this.#server = uiServer;
        this.#manualCommandPort = manualCommandPort;
        this.#robotsPort = robotsPort;
        this.#basketsPort = basketsPort;
        this.#refereePort = refereePort;

        this.#setup();
    }

    async createCompetition(id, name) {
        const competition = new Competition(id, name);

        this.#setCompetition(competition);

        await this.saveCompetition(competition, this.#competitionDirectory);

        this.emit(CompetitionManagerEventName.competitionCreated);
    }

    async saveCompetition() {
        await saveCompetition(this.#competition, this.#competitionDirectory);
        await this.saveCompetitionSummary();
        this.emit(CompetitionManagerEventName.competitionSaved);
    }

    async saveCompetitionSummary() {
        const competitionInfo = await saveCompetitionSummary(this.#competition, this.#competitionDirectory);
        this.emit(CompetitionManagerEventName.competitionSummarySaved, competitionInfo);
        this.#wsServerBroadcast(this.#wss, JSON.stringify({event: 'competition_summary', params: competitionInfo}));
    }

    #setup() {
        loadCompetition(this.#competitionDirectory)
            .then(competition => this.#setCompetition(competition))
            .catch(error => logError(error));

        this.#setupRobotsApi();
        this.#setupUIWebSocket();
        this.#setupManualCommandWebsocket();
        this.#setupBasketsWebSocket();
        this.#setupRefereeWebSocket();
    }

    #setupRobotsApi() {
        this.#robotsApi = new RobotsApi(this.#robotsPort, (method, params) => {
            if (method === 'get_active_game_state') {
                const activeGame = this.#competition?.getActiveGame();

                if (!activeGame) {
                    return null;
                }

                const robotsIds = activeGame.getRobotIds();

                return {
                    is_running: activeGame.isRunning(),
                    targets: robotsIds,
                    baskets: activeGame.getBasketsForRobots(robotsIds),
                }
            }
        });

        this.#robotsApi.on(RobotsApiEventName.connectionsChange, () => {
            // log('RobotsApi connectionsChange');
            const info = this.#robotsApi.getClientsInfo();
            // log(info);
            this.#wsManualCommandServerBroadcastClientsInfo(info);
        });

        this.#robotsApi.on(RobotsApiEventName.sentMessagesChange, () => {
            // log('RobotsApi sentMessagesChange');
            const info = this.#robotsApi.getSentMessagesInfo();
            // log(info);
            this.#wsManualCommandServerBroadcastSentMessagesInfo(info);
        });
    }

    #setupUIWebSocket() {
        this.#wss = new WebSocketServer({server: this.#server});

        this.#wss.on('connection', (ws, req) => {
            log('websocket connection', req.connection.remoteAddress, req.connection.remotePort);

            ws.on('message', (data, isBinary) => {
                const message = isBinary ? data : data.toString();

                log('received:', message);

                try {
                    this.#handleWsMessage(JSON.parse(message));
                } catch (error) {
                    logError(error);
                }
            });

            const activeGame = this.competition?.getActiveGame();

            if (activeGame) {
                ws.send(this.#getGameStateEventJSON(activeGame));
            }
        });
    }

    #setupManualCommandWebsocket() {
        this.#wssManualCommand = new WebSocketServer({port: this.#manualCommandPort});

        this.#wssManualCommand.on('connection', (ws, req) => {
            log('manual command websocket connection', req.connection.remoteAddress, req.connection.remotePort);

            ws.on('message', (data, isBinary) => {
                const message = isBinary ? data : data.toString();

                log('manual command received:', message);

                try {
                    this.#handleManualCommandWsMessage(JSON.parse(message));
                } catch (error) {
                    logError(error);
                }
            });
        });
    }

    #handleManualCommandWsMessage(message) {
        log('handleManualCommandWsMessage', message);

        switch (message.method) {
            case 'signal':
                this.#robotsApi.sendSignal(message.signal, message.targets, message.connectionIds, message.baskets);
                break
            case 'get_clients_info':
                this.#wsManualCommandServerBroadcastClientsInfo(this.#robotsApi.getClientsInfo());
                break;
        }
    }

    #wsManualCommandServerBroadcastClientsInfo(data) {
        this.#wsServerBroadcast(this.#wssManualCommand, JSON.stringify({event: 'clients', params: data}));
    }

    #wsManualCommandServerBroadcastSentMessagesInfo(data) {
        this.#wsServerBroadcast(this.#wssManualCommand, JSON.stringify({event: 'sentMessages', params: data}));
    }

    #setupBasketsWebSocket() {
        this.#wssBaskets = new WebSocketServer({port: this.#basketsPort}, () => {
            log('Opened baskets websocket');
        });

        this.#wssBaskets.on('connection', (ws, req) => {
            log('basket websocket connection', req.connection.remoteAddress, req.connection.remotePort);

            ws.on('message', (data, isBinary) => {
                const message = isBinary ? data : data.toString();

                if (isBinary) {
                    try {
                        const basket = data.readUint8(0);
                        const battery = data.readUint16LE(1);
                        const basketColor = basket === 1 ? 'magenta' : 'blue';

                        log('basket sent:', `${basketColor}, battery ${battery} mV`, message);

                        if (basket === 0) {
                            this.#incrementScore(Basket.blue);
                        } else if (basket === 1) {
                            this.#incrementScore(Basket.magenta);
                        }

                        this.#wsServerBroadcast(this.#wss, JSON.stringify({
                            event: 'battery_change',
                            params: {basket_color: basketColor, voltage: battery}
                        }));
                    } catch (error) {
                        logError(error);
                    }
                } else {
                    log('basket sent:', message);

                    if (message === 'blue') {
                        this.#incrementScore(Basket.blue);
                    } else if (message === 'magenta') {
                        this.#incrementScore(Basket.magenta);
                    }
                }
            });
        });
    }

    #setupRefereeWebSocket() {
        this.#wssReferee = new WebSocketServer({port: this.#refereePort}, () => {
            log('Opened referee websocket');
        });

        this.#wssReferee.on('connection', (ws, req) => {
            log('referee websocket connection', req.connection.remoteAddress, req.connection.remotePort);

            ws.on('message', (data, isBinary) => {
                const message = isBinary ? data : data.toString();

                log('referee sent:', message);

                if (message === 'start_stop') {
                    const activeGame = this.#competition?.getActiveGame();

                    if (activeGame) {
                        if (activeGame.isRunning()) {
                            activeGame.stop();
                        } else {
                            activeGame.start();
                        }
                    } else {
                        log('No active games');
                    }
                }
            });
        });
    }

    #setCompetition(competition) {
        if (this.#competition === null) {
            this.#competition = competition;

            this.#competition.on(CompetitionEventName.changed, () => this.#handleCompetitionChanged());

            this.#competition.on(CompetitionEventName.gameChanged, (changeType, game, params) => this.#handleGameChanged(changeType, game, params));

            this.#competition.on(CompetitionEventName.gameSetActive, (game) => this.#handleGameSetActive(game));

            this.#competition.on(CompetitionEventName.activeGameCleared, () => this.#handleActiveGameCleared());

            this.#competition.on(CompetitionEventName.breakChanged, (breakInfo) => this.#handleBreakChanged(breakInfo));

            this.#competition.proceed();
        }
    }

    async #handleCompetitionChanged() {
        log('handleCompetitionChanged');
        await this.saveCompetition(this.#competition, this.#competitionDirectory);
        this.emit(CompetitionManagerEventName.competitionChanged);
    }

    async #handleGameChanged(changeType, game, params) {
        // log('handleGameChanged');
        this.#broadcastGameState(game);
        this.#handleGameChangeType(changeType, game, params);
        await saveGame(game, this.#competitionDirectory);
        await this.saveCompetitionSummary(this.#competition, this.#competitionDirectory);
        this.emit(CompetitionManagerEventName.gameChanged, changeType, game);
    }

    async #handleGameSetActive(game) {
        await this.saveCompetitionSummary();
        this.emit(CompetitionManagerEventName.gameSetActive, game);
        this.#wsServerBroadcast(this.#wss, JSON.stringify({event: 'game_set_active', params: {id: game.id, robots: game.robots}}));
    }

    async #handleActiveGameCleared() {
        await this.saveCompetitionSummary();
        this.emit(CompetitionManagerEventName.activeGameCleared);
    }

    async #handleBreakChanged(breakInfo) {
        console.log('#handleBreakChanged', breakInfo);
        await this.saveCompetition();
        this.emit(CompetitionManagerEventName.breakChanged);
    }

    #handleGameChangeType(changeType, game, params) {
        log('handleChangeType', changeType);

        if (changeType === 'roundStarted' || changeType === 'freeThrowAttemptStarted') {
            //playAudio('audio/whistle_blow_short.mp3');

            const targets = game.getInGameRobotIds();
            this.#robotsApi.start(targets, game.getBasketsForRobots(targets), 500);

        } else if (changeType === 'roundStopped' || changeType === 'freeThrowAttemptEnded') {
            //playAudio('audio/whistle_blow_long.mp3');
            this.#robotsApi.stop(game.getRobotIds(), 500);

        }/* else if (changeType === 'roundEnded') {
            playAudio('audio/basketball_buzzer.mp3');
        }*/

        this.#wsServerBroadcast(this.#wss, JSON.stringify({
            event: 'game_state_change',
            params: Object.assign({type: changeType, id: game.id}, params)
        }));
    }

    #wsServerBroadcast(wss, data) {
        wss.clients.forEach(function each(client) {
            if (client.readyState === WebSocket.OPEN) {
                client.send(data);
            }
        });
    }

    #broadcastGameState(game) {
        log('broadcastGameState');
        this.#wsServerBroadcast(this.#wss, this.#getGameStateEventJSON(game));
    }

    #getGameStateEventJSON(game) {
        return JSON.stringify({event: 'game_state', params: game && game.getInfo(), serverTime: Date.now()});
    }

    #handleWsMessage(message) {
        log('handleWsMessage', message);

        if (message.method === 'set_break') {
            this.#competition.setBreak(message.params.isEnabled, message.params.endTime);
            return;
        }

        const activeGame = this.#competition.getActiveGame();

        if (activeGame) {
            if (message.method === 'set_ready') {
                activeGame.setReady(message.params.sideIndex, message.params.isReady);
                return;
            } else if (message.method === 'clear_active_game') {
                this.#competition.clearActiveGame();
                return;
            }
        }

        const gameID = message.params.gameID;
        const game = this.#competition.getGame(gameID);

        if (!game) {
            log(`Game (id = ${game.id}) not found`);
            return;
        }

        if (game.hasEnded) {
            // log(`Game (id = ${game.id}) has ended`);
            return;
        }

        if (activeGame && activeGame.id !== game.id && !activeGame.hasEnded) {
            log(`Another game (id = ${game.id}) already active`);
            return;
        }

        if (!activeGame || activeGame.hasEnded) {
            this.#competition.setActiveGame(gameID);
        }

        if (this.#competition.getActiveGame().id !== gameID) {
            log(`Game (id = ${game.id}) not active`);
            return;
        }

        switch (message.method) {
            case 'set_active':
                const activeGame = this.competition?.getActiveGame();

                if (activeGame.id === game.id) {
                    this.#broadcastGameState(game)
                }
                break;
            case 'start_game':
                game.start();
                break;
            case 'stop_game':
                game.stop()
                break;
            case 'end_round':
                game.endRound();
                break;
            case 'increment_blue':
                game.incrementScore(Basket.blue);
                break;
            case 'increment_magenta':
                game.incrementScore(Basket.magenta);
                break;
            case 'increment_fouls_left':
                game.incrementFouls(0);
                break;
            case 'increment_fouls_right':
                game.incrementFouls(1);
                break;
            case 'confirm_game':
                game.confirm();
                break;
            case 'set_score_validity':
                game.setScoreValidity(message.params.sideIndex, message.params.scoreIndex, message.params.isValid);
                break;
            case 'set_foul_validity':
                game.setFoulValidity(message.params.sideIndex, message.params.foulIndex, message.params.isValid);
                break;
        }
    }

    #incrementScore(basket) {
        const activeGame = this.#competition?.getActiveGame();

        if (!activeGame || activeGame.hasEnded) {
            return;
        }

        activeGame.incrementScore(basket);
    }

    manualStart(targets, baskets) {
        this.#robotsApi.start(targets, baskets);
    }

    manualStop(targets) {
        this.#robotsApi.stop(targets);
    }
}